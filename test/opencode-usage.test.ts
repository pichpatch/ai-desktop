// OpenCode usage with a stand-in for the Keychain and for the network.
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { OpencodeUsage, USAGE_URL, opencodeWindows, type Vault } from "../src/main/opencode-usage";

const dir = mkdtempSync(join(tmpdir(), "ai-desktop-opencode-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const flip = (data: Buffer) => Buffer.from(data.map((byte) => byte ^ 0xff));
const vault: Vault = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => flip(Buffer.from(text)),
  decryptString: (data) => flip(data).toString(),
};
const KEY = "sk-test-0123456789";
const ANSWER = {
  usage: {
    rolling: { status: "ok", percent: 25, resetsAt: "2026-12-09T05:00:00Z" },
    weekly: { status: "ok", percent: 40, resetsAt: "2026-12-14T00:00:00Z" },
    monthly: { status: "rate-limited", percent: 100, resetsAt: "2027-01-01T00:00:00Z" },
  },
};

let n = 0;
function setup(answer: () => Response | Promise<Response> = () => Response.json(ANSWER)) {
  const file = join(dir, `${n++}`, "key");
  const calls: [string, RequestInit][] = [];
  const usage = new OpencodeUsage(file, vault, (async (url: string, init: RequestInit) => {
    calls.push([url, init]);
    return answer();
  }) as typeof fetch);
  return { file, calls, usage };
}

describe("OpenCode usage", () => {
  it("shows the 5 hour, weekly and monthly windows", () => {
    expect(opencodeWindows(ANSWER)).toEqual([
      { label: "5h", leftPercent: 75, resetsAt: Date.parse("2026-12-09T05:00:00Z") / 1000 },
      { label: "weekly", leftPercent: 60, resetsAt: Date.parse("2026-12-14T00:00:00Z") / 1000 },
      { label: "monthly", leftPercent: 0, resetsAt: Date.parse("2027-01-01T00:00:00Z") / 1000 },
    ]);
    expect(opencodeWindows({ usage: { weekly: { percent: "9" } } })).toEqual([]);
    expect(opencodeWindows(null)).toEqual([]);
  });

  it("asks nothing without a key", async () => {
    const { usage, calls } = setup();
    expect(await usage.read()).toMatchObject({ windows: [], key: false });
    expect(calls).toEqual([]);
  });

  it("keeps the key encrypted and private, and sends it only to the usage address", async () => {
    const { usage, calls, file } = setup();
    expect(usage.save(`  ${KEY}\n`)).toBe("");
    expect(readFileSync(file).toString()).not.toContain(KEY);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    const read = await usage.read();
    expect(read.windows.map((w) => w.label)).toEqual(["5h", "weekly", "monthly"]);
    expect(JSON.stringify(read)).not.toContain(KEY);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe(USAGE_URL);
    expect(calls[0][1]).toMatchObject({ headers: { authorization: `Bearer ${KEY}` }, redirect: "error" });
    usage.forget();
    expect(await usage.read()).toMatchObject({ key: false });
  });

  it.each(["", "short", "two words of a key", `${KEY}\r\nx-other: 1`, 42, undefined])("refuses %j as a key", (key) => {
    const { usage, file } = setup();
    expect(usage.save(key)).not.toBe("");
    expect(() => statSync(file)).toThrow();
  });

  it("does not save a key it cannot encrypt", () => {
    const file = join(dir, "plain", "key");
    const usage = new OpencodeUsage(file, { ...vault, isEncryptionAvailable: () => false });
    expect(usage.save(KEY)).toContain("not saved");
    expect(() => statSync(file)).toThrow();
  });

  it("says so when saving fails, such as a refused Keychain prompt", () => {
    const refused = { ...vault, encryptString: () => { throw new Error("denied"); } };
    const usage = new OpencodeUsage(join(dir, "denied", "key"), refused);
    expect(usage.save(KEY)).toBe("The key could not be saved.");
  });

  it.each([
    [401, "refused the key"],
    [403, "not covered"],
    [500, "answered 500"],
  ])("says what a %i means", async (status, note) => {
    const { usage } = setup(() => new Response("{}", { status }));
    usage.save(KEY);
    expect((await usage.read()).note).toContain(note);
  });

  it("survives no network, an answer that is not JSON and a damaged key file", async () => {
    const offline = setup(() => Promise.reject(new Error(`Bearer ${KEY}`)));
    offline.usage.save(KEY);
    const read = await offline.usage.read();
    expect(read.note).toContain("could not be reached");
    expect(JSON.stringify(read)).not.toContain(KEY);
    const odd = setup(() => new Response("<html>"));
    odd.usage.save(KEY);
    expect((await odd.usage.read()).windows).toEqual([]);
    const damaged = new OpencodeUsage(odd.file, { ...vault, decryptString: () => { throw new Error("bad"); } });
    writeFileSync(odd.file, "x");
    expect((await damaged.read()).note).toContain("cannot be read");
  });
});
