// Your named API keys (Issue #8). accounts/accounts.yaml holds only names; each key is its own
// file, encrypted by the macOS Keychain. A key is read only to start a run that uses its account.
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Vault } from "../opencode-usage";
import type { Store } from "./store";

/** The app makes every id, so none can name a file outside the accounts folder. */
export const ACCOUNT_ID = /^acc-[0-9a-f]{8}$/;

// The one variable each AI reads its key from, by each CLI's documentation. None has been tried
// with a real key.
const VARIABLE: Record<Exclude<AgentCli, "opencode">, string> = {
  claude: "ANTHROPIC_API_KEY",
  codex: "CODEX_API_KEY",
  agy: "GEMINI_API_KEY",
};
// OpenCode reads a different one for each provider; no other provider can have an account.
const OPENCODE: Record<string, string> = {
  opencode: "OPENCODE_API_KEY",
  "opencode-go": "OPENCODE_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
};

const AIS: AgentCli[] = ["claude", "codex", "opencode", "agy"];

export class Accounts {
  constructor(
    private readonly store: Store,
    private readonly vault: Vault,
  ) {}

  private get folder(): string {
    return join(this.store.root, "accounts");
  }

  private get listFile(): string {
    return join(this.folder, "accounts.yaml");
  }

  private keyFile(id: string): string {
    return join(this.folder, `${id}.key`);
  }

  /** The saved entries that are well formed; throws when the file cannot be read. Test: test/team-accounts.test.ts */
  private read(): AccountView[] {
    const saved = this.store.read<unknown>(this.listFile, []);
    return (Array.isArray(saved) ? saved : []).flatMap((a: any): AccountView[] => {
      if (!ACCOUNT_ID.test(a?.id) || typeof a.name !== "string" || !AIS.includes(a.cli)) return [];
      if (a.cli === "opencode" && !Object.hasOwn(OPENCODE, a.provider)) return [];
      return [{ id: a.id, name: a.name, cli: a.cli, ...(a.cli === "opencode" ? { provider: a.provider } : {}) }];
    });
  }

  /** The accounts, none when the file cannot be read. Test: test/team-accounts.test.ts */
  list(): AccountView[] {
    try {
      return this.read();
    } catch {
      return [];
    }
  }

  /** An account's name, or its id when it is gone. Test: test/team-accounts.test.ts */
  name(id: string): string {
    return this.list().find((a) => a.id === id)?.name ?? id;
  }

  /**
   * Saves a new account; returns why not, else "". Side effects: writes the encrypted key file and
   * the list. Nothing is written when the key cannot be encrypted. Test: test/team-accounts.test.ts
   */
  add(name: unknown, cli: unknown, key: unknown, provider?: unknown): string {
    const label = typeof name === "string" ? name.trim() : "";
    const secret = typeof key === "string" ? key.trim() : "";
    if (!label || label.length > 60 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(label)) return "Give a name of one line, at most 60 characters.";
    if (!AIS.includes(cli as AgentCli)) return "Choose the AI.";
    if (cli === "opencode" && !(typeof provider === "string" && Object.hasOwn(OPENCODE, provider))) return "Choose the OpenCode provider.";
    // One word of printable characters. A very short one would make `[key]` replace ordinary text.
    if (!/^[\x21-\x7e]{8,512}$/.test(secret)) return "That does not look like a key.";
    if (!this.vault.isEncryptionAvailable()) return "This computer cannot encrypt the key, so it is not saved.";
    let written = "";
    try {
      const all = this.read();
      if (all.some((a) => a.cli === cli && a.name.toLowerCase() === label.toLowerCase())) return `There is already an account named ${label} for ${cli}.`;
      const encrypted = this.vault.encryptString(secret);
      let id: string;
      do id = `acc-${randomBytes(4).toString("hex")}`;
      while (all.some((a) => a.id === id) || existsSync(this.keyFile(id)));
      mkdirSync(this.folder, { recursive: true, mode: 0o700 });
      chmodSync(this.folder, 0o700);
      writeFileSync((written = this.keyFile(id)), encrypted, { mode: 0o600 });
      this.store.write(this.listFile, [...all, { id, name: label, cli, ...(cli === "opencode" ? { provider } : {}) }]);
    } catch {
      // A refused Keychain prompt, or files that cannot be read or written. No key is left behind.
      if (written) rmSync(written, { force: true });
      return "The account could not be saved.";
    }
    return "";
  }

  /** Removes an account and its key. Side effect: deletes the key file. Test: test/team-accounts.test.ts */
  remove(id: unknown): void {
    if (typeof id !== "string" || !ACCOUNT_ID.test(id)) return;
    // The list first: when it cannot be read or written, the account stays whole.
    this.store.write(this.listFile, this.read().filter((a) => a.id !== id));
    rmSync(this.keyFile(id), { force: true });
  }

  /**
   * Why a model's account cannot be used, or "" (also for a model with no account). The words
   * follow "this model is". Test: test/team-accounts.test.ts
   */
  problem(choice: ModelChoice): string {
    if (!choice.account) return "";
    const account = this.list().find((a) => a.id === choice.account);
    if (!account) return "missing its account";
    if (account.cli !== choice.cli) return "set to an account of another AI";
    if (account.cli === "opencode" && choice.model.split("/")[0] !== account.provider) return "set to an account of another provider";
    return existsSync(this.keyFile(account.id)) ? "" : "missing its saved key";
  }

  /**
   * The variable and key for a run on an account model. Side effect: reads and decrypts the key.
   * Test: test/team-accounts.test.ts
   */
  open(choice: ModelChoice): { variable: string; key: string } | { why: string } {
    const why = this.problem(choice);
    if (why || !choice.account) return { why: `this model is ${why || "without an account"}` };
    const variable = choice.cli === "opencode" ? OPENCODE[choice.model.split("/")[0]] : VARIABLE[choice.cli];
    try {
      return { variable, key: this.vault.decryptString(readFileSync(this.keyFile(choice.account))) };
    } catch {
      return { why: "the saved key cannot be read; remove the account and add it again" };
    }
  }
}
