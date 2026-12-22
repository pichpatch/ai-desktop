// The API-key accounts (Issue #8), with a stand-in for the Mac's encryption. No real key.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { Accounts } from "../src/main/team/accounts";
import { choiceKey, choiceLabel, nameAccounts, validChoice } from "../src/main/team/roles";
import { Store } from "../src/main/team/store";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const KEY = "sk-test-0123456789abcdef";

function make(available = true) {
  const root = mkdtempSync(join(tmpdir(), "ai-desktop-accounts-"));
  dirs.push(root);
  const store = new Store(root);
  const accounts = new Accounts(store, {
    isEncryptionAvailable: () => available,
    encryptString: (text) => Buffer.from([...Buffer.from(text)].map((b) => b ^ 0x5a)),
    decryptString: (data) => Buffer.from([...data].map((b) => b ^ 0x5a)).toString(),
  });
  return { root, store, accounts, folder: join(root, "accounts") };
}

const model = (cli: AgentCli, account: string, name = "m"): ModelChoice => ({ cli, model: name, effort: "", account });

describe("accounts (AC-04, SEC-2.1, 2.5, 2.7)", () => {
  it("stores no readable key, lists name and AI only, and removes the key file", () => {
    const { accounts, folder } = make();
    expect(accounts.add("work", "claude", `  ${KEY}\n`)).toBe("");
    const [account] = accounts.list();
    expect(account).toEqual({ id: expect.stringMatching(/^acc-[0-9a-f]{8}$/), name: "work", cli: "claude" });
    expect(readdirSync(folder).sort()).toEqual([`${account.id}.key`, "accounts.yaml"].sort());
    for (const file of readdirSync(folder)) {
      expect(readFileSync(join(folder, file), "utf8")).not.toContain(KEY);
      expect(statSync(join(folder, file)).mode & 0o777).toBe(0o600);
    }
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    accounts.remove(account.id);
    expect(accounts.list()).toEqual([]);
    expect(readdirSync(folder)).toEqual(["accounts.yaml"]);
  });

  it("writes nothing when the key cannot be encrypted", () => {
    const { accounts, root } = make(false);
    expect(accounts.add("work", "claude", KEY)).toContain("cannot encrypt");
    expect(readdirSync(root)).toEqual([]);
  });

  it("refuses a bad name, key, AI or provider, and the same name twice for one AI", () => {
    const { accounts } = make();
    for (const [name, cli, key, provider] of [
      ["", "claude", KEY],
      ["a\nb", "claude", KEY],
      ["x".repeat(61), "claude", KEY],
      ["a", "sh", KEY],
      ["a", "claude", "short"],
      ["a", "claude", "two words here"],
      ["a", "claude", "k".repeat(513)],
      ["a", "opencode", KEY, "github-copilot"],
      ["a", "opencode", KEY, "__proto__"],
    ]) {
      expect(accounts.add(name, cli, key, provider)).not.toBe("");
    }
    expect(accounts.add("work", "claude", KEY)).toBe("");
    expect(accounts.add("Work", "claude", KEY)).toContain("already");
    expect(accounts.add("work", "codex", KEY)).toBe("");
  });

  it("leaves no key behind when the list cannot be written, and removes nothing it cannot list", () => {
    const { accounts, folder, store } = make();
    accounts.add("work", "claude", KEY);
    const [{ id }] = accounts.list();
    const write = store.write.bind(store);
    store.write = () => {
      throw new Error("disk full");
    };
    expect(accounts.add("other", "claude", KEY)).toContain("could not be saved");
    expect(() => accounts.remove(id)).toThrow("disk full");
    store.write = write;
    expect(readdirSync(folder).sort()).toEqual([`${id}.key`, "accounts.yaml"].sort());
    expect(accounts.list()).toHaveLength(1);
  });

  it("never overwrites a list it cannot read", () => {
    const { accounts, folder } = make();
    accounts.add("work", "claude", KEY);
    writeFileSync(join(folder, "accounts.yaml"), "[unclosed");
    expect(accounts.list()).toEqual([]);
    expect(accounts.add("other", "claude", KEY)).toContain("could not be saved");
    expect(readFileSync(join(folder, "accounts.yaml"), "utf8")).toBe("[unclosed");
  });
});

describe("which key a run gets (AC-05, SEC-2.3, 2.4)", () => {
  it("gives the one variable of the AI, and of the provider for OpenCode", () => {
    const { accounts } = make();
    const variable = (cli: AgentCli, name = "m", provider?: string) => {
      accounts.add(`${cli}-${provider}`, cli, KEY, provider);
      const { id } = accounts.list().at(-1)!;
      return accounts.open(model(cli, id, name));
    };
    expect(variable("claude")).toEqual({ variable: "ANTHROPIC_API_KEY", key: KEY });
    expect(variable("codex")).toEqual({ variable: "CODEX_API_KEY", key: KEY });
    expect(variable("agy")).toEqual({ variable: "GEMINI_API_KEY", key: KEY });
    expect(variable("opencode", "opencode-go/m", "opencode-go")).toEqual({ variable: "OPENCODE_API_KEY", key: KEY });
    expect(variable("opencode", "openai/m", "openai")).toEqual({ variable: "OPENAI_API_KEY", key: KEY });
    expect(variable("opencode", "anthropic/m", "openai")).toEqual({ why: "this model is set to an account of another provider" });
  });

  it("refuses another AI's account, a missing one, a bad id and a missing key file", () => {
    const { accounts, folder, store } = make();
    accounts.add("work", "claude", KEY);
    const [{ id }] = accounts.list();
    expect(accounts.problem(model("codex", id))).toBe("set to an account of another AI");
    expect(accounts.problem(model("claude", "acc-00000000"))).toBe("missing its account");
    // A hand-edited list cannot point outside the folder.
    store.write(join(folder, "accounts.yaml"), [{ id: "../x", name: "bad", cli: "claude" }]);
    expect(accounts.list()).toEqual([]);
    expect(accounts.problem(model("claude", "../x"))).toBe("missing its account");
    store.write(join(folder, "accounts.yaml"), [{ id, name: "work", cli: "claude" }]);
    rmSync(join(folder, `${id}.key`));
    expect(accounts.problem(model("claude", id))).toBe("missing its saved key");
    expect(accounts.problem({ cli: "claude", model: "m", effort: "" })).toBe("");
  });

  it("keeps a bad account id on a model instead of falling back to your sign-in", () => {
    for (const account of ["../x", 7, "acc-xyz"]) {
      expect(validChoice({ cli: "claude", model: "m", effort: "", account })).toMatchObject({ account: "invalid" });
    }
    expect(validChoice({ cli: "claude", model: "m", effort: "", account: "" })).toEqual({ cli: "claude", model: "m", effort: "" });
  });

  it("remembers and labels a model by its account too", () => {
    const choice = model("claude", "acc-0123abcd");
    expect(choiceKey(choice)).toBe("claude:m@acc-0123abcd");
    nameAccounts((id) => (id === "acc-0123abcd" ? "work" : id));
    expect(choiceLabel(choice)).toBe("claude · m · work");
    nameAccounts((id) => id);
  });
});

describe("settings (AC-06)", () => {
  it("checks the saved default models and plugins on read", () => {
    const { store, root } = make();
    writeFileSync(
      join(root, "settings.yaml"),
      stringify({ models: { dev: [{ cli: "sh", model: "x", effort: "" }], qa: [{ cli: "agy", model: "g", effort: "" }, { cli: "codex", model: "g", effort: "" }], root: [] }, hiddenPlugins: ["a@b", 4] }),
    );
    expect(store.defaultModels()).toEqual({ qa: [{ cli: "codex", model: "g", effort: "" }] });
    expect(store.hiddenPlugins()).toEqual(["a@b"]);
    store.setPluginShown("c@d", false);
    store.setPluginShown("a@b", true);
    expect(store.hiddenPlugins()).toEqual(["c@d"]);
    expect(store.createProject("accounts", "", root)).toBe("accounts-2");
  });
});
