// Who Cloudflare Access says is asking. Cloudflare puts a signed note on each request it lets
// through; it is checked here again, so a request that did not come through Cloudflare is refused.
import { createPublicKey, type KeyObject, verify } from "node:crypto";

export interface AccessSettings {
  /** The team's name at Cloudflare, `something.cloudflareaccess.com`. */
  domain: string;
  /** The Application Audience (AUD) tag of the application there. */
  audience: string;
  /** The one email address that is let in. */
  owner: string;
}

/** Whether the settings are complete; without them nothing is served at the web address. Test: test/web-access.test.ts */
export function validAccess(value: any): value is AccessSettings {
  return (
    /^[a-z0-9-]+\.cloudflareaccess\.com$/.test(value?.domain) &&
    typeof value.audience === "string" && /^[a-f0-9]{32,128}$/i.test(value.audience) &&
    typeof value.owner === "string" && /^[^\s@]+@[^\s@]+$/.test(value.owner)
  );
}

/** Cloudflare's current public keys, as it publishes them. Side effect: network. */
const download = async (url: string): Promise<unknown> => {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Status ${response.status}`);
  return response.json();
};

const HOUR = 3_600_000;
const MINUTE = 60_000;

export class Access {
  private keys = new Map<string, KeyObject>();
  private readAt = -Infinity;
  private triedAt = -Infinity;
  private reading?: Promise<void>;

  constructor(
    private readonly settings: AccessSettings,
    private readonly get: (url: string) => Promise<unknown> = download,
    private readonly now: () => number = Date.now,
  ) {}

  /** Until when the owner is let in with this token, in epoch milliseconds; undefined refuses it. Test: test/web-access.test.ts */
  async check(token: unknown): Promise<number | undefined> {
    if (typeof token !== "string" || token.length > 8192) return undefined;
    const parts = token.split(".");
    if (parts.length !== 3) return undefined;
    const head = part(parts[0]);
    // The algorithm is ours to choose, never the token's.
    if (head?.alg !== "RS256" || typeof head.kid !== "string") return undefined;
    const key = await this.key(head.kid);
    if (!key || !verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], "base64url"))) return undefined;
    const said = part(parts[1]);
    const { domain, audience, owner } = this.settings;
    if (said?.iss !== `https://${domain}`) return undefined;
    if (!(Array.isArray(said.aud) ? said.aud : [said.aud]).includes(audience)) return undefined;
    const now = this.now();
    if (typeof said.exp !== "number" || said.exp * 1000 <= now) return undefined;
    // This clock may be a little behind Cloudflare's.
    if (said.nbf !== undefined && !(said.nbf * 1000 <= now + MINUTE)) return undefined;
    if (typeof said.email !== "string" || said.email.toLowerCase() !== owner.toLowerCase()) return undefined;
    return said.exp * 1000;
  }

  /** One of Cloudflare's keys. They change now and then: read each hour, and at most once a minute for an unknown one. */
  private async key(id: string): Promise<KeyObject | undefined> {
    const now = this.now();
    if ((!this.keys.has(id) || now - this.readAt > HOUR) && now - this.triedAt > MINUTE) {
      this.triedAt = now;
      this.reading = this.read().finally(() => (this.reading = undefined));
    }
    await this.reading;
    // Keys that could not be read again for a day are no longer trusted.
    return this.now() - this.readAt < 24 * HOUR ? this.keys.get(id) : undefined;
  }

  private async read(): Promise<void> {
    try {
      const { keys } = (await this.get(`https://${this.settings.domain}/cdn-cgi/access/certs`)) as { keys: any[] };
      this.keys = new Map(keys.filter((k) => k.kty === "RSA").map((k) => [String(k.kid), createPublicKey({ key: k, format: "jwk" })]));
      this.readAt = this.now();
    } catch {
      // Cloudflare cannot be reached: the keys already known are used for now.
    }
  }
}

/** The JSON object in one part of a token. */
function part(text: string): any {
  try {
    const value = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
    return value && typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
}
