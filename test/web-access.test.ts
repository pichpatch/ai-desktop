// The login check: only Cloudflare's own signature, for this application and the owner, opens the door.
import { createHmac, generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Access, validAccess } from "../src/main/web/access";

const settings = { domain: "team.cloudflareaccess.com", audience: "a".repeat(64), owner: "Owner@example.com" };
const ours = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const NOW = Date.UTC(2027, 0, 1);
const seconds = NOW / 1000;
const good = { iss: "https://team.cloudflareaccess.com", aud: [settings.audience], email: "owner@example.com", exp: seconds + 600, nbf: seconds };
const code = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const published = (key: KeyObject, kid: string) => ({ ...key.export({ format: "jwk" }), kid, alg: "RS256" });

/** A token as Cloudflare makes it, with changes. */
function token(claims: object = {}, head: object = {}, key = ours.privateKey): string {
  const text = `${code({ alg: "RS256", kid: "k1", ...head })}.${code({ ...good, ...claims })}`;
  return `${text}.${sign("RSA-SHA256", Buffer.from(text), key).toString("base64url")}`;
}

function make() {
  const state = { now: NOW, reads: 0, down: false, keys: [published(ours.publicKey, "k1")] };
  const access = new Access(settings, async (url) => {
    state.reads++;
    expect(url).toBe("https://team.cloudflareaccess.com/cdn-cgi/access/certs");
    if (state.down) throw new Error("offline");
    return { keys: state.keys };
  }, () => state.now);
  return { access, state };
}

describe("Cloudflare Access token", () => {
  it("lets the owner in until the token ends", async () => {
    const { access, state } = make();
    expect(await access.check(token())).toBe(NOW + 600_000);
    expect(await access.check(token({ aud: settings.audience }))).toBe(NOW + 600_000);
    expect(state.reads).toBe(1);
  });

  it.each([
    ["nothing", undefined],
    ["not a token", "abc"],
    ["another person", token({ email: "guest@example.com" })],
    ["no email", token({ email: undefined })],
    ["another team", token({ iss: "https://evil.cloudflareaccess.com" })],
    ["another application", token({ aud: ["b".repeat(64)] })],
    ["ended", token({ exp: seconds })],
    ["no end", token({ exp: undefined })],
    ["not valid yet", token({ nbf: seconds + 600 })],
    ["signed by somebody else", token({}, {}, other.privateKey)],
    ["a key Cloudflare does not have", token({}, { kid: "k9" }, other.privateKey)],
  ])("refuses: %s", async (_name, given) => {
    expect(await make().access.check(given)).toBeUndefined();
  });

  it("refuses a changed text, no signature, and a signature made with the public key", async () => {
    const { access } = make();
    const [head, , signature] = token().split(".");
    expect(await access.check(`${head}.${code({ ...good, exp: seconds + 9e6 })}.${signature}`)).toBeUndefined();
    expect(await access.check(`${code({ alg: "none", kid: "k1" })}.${code(good)}.`)).toBeUndefined();
    const text = `${code({ alg: "HS256", kid: "k1" })}.${code(good)}`;
    const hmac = createHmac("sha256", ours.publicKey.export({ type: "spki", format: "pem" })).update(text).digest("base64url");
    expect(await access.check(`${text}.${hmac}`)).toBeUndefined();
  });

  it("reads a new key, but asks Cloudflare at most once a minute", async () => {
    const { access, state } = make();
    await access.check(token());
    state.keys = [published(other.publicKey, "k2")];
    const next = token({}, { kid: "k2" }, other.privateKey);
    expect(await access.check(next)).toBeUndefined();
    expect(state.reads).toBe(1);
    state.now += 61_000;
    expect(await access.check(next)).toBeDefined();
    // The old key is gone from Cloudflare's list, so it no longer opens anything.
    expect(await access.check(token())).toBeUndefined();
  });

  it("refuses everybody when Cloudflare's keys were never read", async () => {
    const { access, state } = make();
    state.down = true;
    expect(await access.check(token())).toBeUndefined();
  });

  it("knows incomplete settings", () => {
    expect(validAccess(settings)).toBe(true);
    for (const wrong of [undefined, {}, { ...settings, domain: "evil.example.com" }, { ...settings, audience: "" }, { ...settings, owner: "x" }]) expect(validAccess(wrong)).toBe(false);
  });
});
