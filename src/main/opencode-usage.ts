// OpenCode Go usage from its official usage address, with a key you give the app once. The key is
// kept encrypted by the macOS Keychain, sent only to that address, and never logged or shown again.
// OpenCode's own credential files are never read. https://opencode.ai/docs/console/go/
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { usageWindow } from "./usage";

export const USAGE_URL = "https://opencode.ai/inference/go/v1/usage";

const METERS = [["rolling", "5h"], ["weekly", "weekly"], ["monthly", "monthly"]] as const;

/** The encryption of this Mac: Electron's `safeStorage`, or a stand-in in tests. */
export interface Vault {
  isEncryptionAvailable(): boolean;
  encryptString(text: string): Buffer;
  decryptString(data: Buffer): string;
}

/** The answer of the usage address to the three windows. Test: test/opencode-usage.test.ts */
export function opencodeWindows(answer: any): UsageWindow[] {
  return METERS.flatMap(([meter, label]) => {
    const { percent, resetsAt } = answer?.usage?.[meter] ?? {};
    if (typeof percent !== "number" || !Number.isFinite(percent)) return [];
    return [usageWindow(label, 100 - percent, Math.floor(Date.parse(resetsAt) / 1000))];
  });
}

/** The one key file, and what it takes to read the usage with it. Test: test/opencode-usage.test.ts */
export class OpencodeUsage {
  constructor(
    private file: string,
    private vault: Vault,
    private request: typeof fetch = fetch,
  ) {}

  /** Saves the key you typed; returns why not, else "". Side effect: writes the encrypted file. Test: test/opencode-usage.test.ts */
  save(key: unknown): string {
    const text = typeof key === "string" ? key.trim() : "";
    // One word of printable characters, so it cannot add a header of its own.
    if (!/^[\x21-\x7e]{10,500}$/.test(text)) return "That does not look like a key.";
    if (!this.vault.isEncryptionAvailable()) return "This computer cannot encrypt the key, so it is not saved.";
    try {
      const secret = this.vault.encryptString(text);
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      writeFileSync(this.file, secret, { mode: 0o600 });
      // The mode above is only used for a new file.
      chmodSync(this.file, 0o600);
    } catch {
      // A refused Keychain prompt or a folder that cannot be written.
      return "The key could not be saved.";
    }
    return "";
  }

  /** Deletes the saved key, if there is one. Test: test/opencode-usage.test.ts */
  forget(): void {
    rmSync(this.file, { force: true });
  }

  /** The usage to show. Side effect: with a saved key, one request to the usage address, with no prompt. Test: test/opencode-usage.test.ts */
  async read(): Promise<CliUsage> {
    if (!existsSync(this.file)) return { windows: [], note: "Add your OpenCode Go key to see usage", key: false };
    const none = (note: string) => ({ windows: [], note, key: true });
    let key: string;
    try {
      key = this.vault.decryptString(readFileSync(this.file));
    } catch {
      return none("The saved key cannot be read. Forget it and add it again.");
    }
    try {
      // A redirect would carry the key to another address.
      const response = await this.request(USAGE_URL, {
        headers: { authorization: `Bearer ${key}` },
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
      if (response.status === 401) return none("OpenCode refused the key");
      if (response.status === 403) return none("The key is not covered by OpenCode Go");
      if (!response.ok) return none(`Usage unknown (OpenCode answered ${response.status})`);
      const windows = opencodeWindows(await response.json());
      return { windows, note: windows.length ? "" : "Usage unknown", key: true };
    } catch {
      // The error is dropped: its text could repeat the request.
      return none("Usage unknown: OpenCode could not be reached");
    }
  }
}
