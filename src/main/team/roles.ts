// The 16 roles, who may ask whom, and each role's default model list. `pentest` is a command,
// not a role.
import { ACCOUNT_ID } from "./accounts";

export const ROLES = [
  "pm",
  "po",
  "tech-lead",
  "design-lead",
  "qa-lead",
  "cybersecurity",
  "devops",
  "dev",
  "qa",
  "design",
  "design-tester",
  "junior-dev",
  "junior-qa",
  "junior-design",
  "code-reviewer",
  "issue-reviewer",
] as const;

/** The roles that join a feature's chat when you or pm bring them in. pm is always in it. */
export const MEMBERS: string[] = ["po", "tech-lead", "design-lead", "qa-lead", "devops", "cybersecurity"];

/** Reviewers never get the conversation, and until commands exist they never resume a session. */
export const REVIEWERS: string[] = ["code-reviewer", "issue-reviewer", "design-tester"];

const JUNIOR_OF: Record<string, string> = { dev: "junior-dev", qa: "junior-qa", design: "junior-design" };

/** Whether this is one of the 16 roles. Test: test/team-parse.test.ts */
export function isRole(name: string): boolean {
  return (ROLES as readonly string[]).includes(name);
}

/** Whether an agent's `@` may run that role. Only the owner calls devops. Test: test/team-engine.test.ts */
export function mayCall(from: string, to: string): boolean {
  if (from === "pm") return to !== "devops" && to !== "pm";
  if (from === "qa-lead" && ["design-lead", "tech-lead", "cybersecurity"].includes(to)) return true;
  return JUNIOR_OF[from] === to || (from === "design" && to === "design-tester");
}

const claude = (model: string): ModelChoice => ({ cli: "claude", model, effort: "medium" });
const codex = (model: string): ModelChoice => ({ cli: "codex", model, effort: "medium" });

/** A new session's models for a role: the one in use first. Test: test/team-engine.test.ts */
export function defaultModels(role: string): ModelChoice[] {
  // Keep the PM's primary model. Each specialist uses the shared Agents table.
  const open = (model: string, effort = ""): ModelChoice => ({ cli: "opencode", model: "opencode-go/" + model, effort });
  switch (role) {
    case "pm": return [open("deepseek-v4.1-flash"), codex("gpt-6.3-astra")];
    case "design-lead": return [codex("gpt-6.3-astra")];
    case "cybersecurity": return [codex("gpt-6.2-sol")];
    case "design": case "qa": case "code-reviewer": return [open("hy4-flash")];
    case "design-tester": return [open("minimax-m3.1-flash")];
    case "junior-design": return [codex("gpt-6-luna")];
    case "junior-qa": return [open("deepseek-v4.1-flash", "high")];
    case "junior-dev": return [claude("claude-haiku-5-5")];
    case "issue-reviewer": return [claude("claude-fable-5-2")];
    case "dev": case "devops": return [claude("claude-sonnet-5-5")];
    default: return [claude("claude-opus-5-5")];
  }
}

/**
 * A model entry that is safe to pass to a CLI, or undefined. Model names become program
 * arguments, so one may not start with "-". Test: test/team-engine.test.ts
 */
export function validChoice(value: unknown): ModelChoice | undefined {
  const { cli, model, effort, account } = (value ?? {}) as Partial<ModelChoice>;
  if (cli !== "claude" && cli !== "codex" && cli !== "opencode" && cli !== "agy") return undefined;
  if (typeof model !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._/:-]{0,99}$/.test(model)) return undefined;
  if (typeof effort !== "string" || !/^[a-z]{0,10}$/.test(effort)) return undefined;
  if (account === undefined || account === null || account === "") return { cli, model, effort };
  // A bad account id must not turn into your own sign-in: it stays, and matches no account.
  return { cli, model, effort, account: typeof account === "string" && ACCOUNT_ID.test(account) ? account : "invalid" };
}

/** The name a model is remembered by. Test: test/team-engine.test.ts */
export function choiceKey(choice: ModelChoice): string {
  return `${choice.cli}:${choice.model}${choice.account ? `@${choice.account}` : ""}`;
}

let accountName = (id: string): string => id;

/** Where labels read account names from; the app sets it once. Test: test/team-accounts.test.ts */
export function nameAccounts(lookup: (id: string) => string): void {
  accountName = lookup;
}

/** The label shown in the chat. Test: test/team-engine.test.ts */
export function choiceLabel(choice: ModelChoice): string {
  return `${choice.cli} · ${choice.model}${choice.account ? ` · ${accountName(choice.account)}` : ""}`;
}

/**
 * The model's context window in tokens, for the percent the app shows. These are assumptions, not
 * read from the CLIs: Claude 200k (1M with a `[1m]` model name), Codex 272k, OpenCode 128k,
 * agy 1M.
 * Test: test/team-sessions.test.ts
 */
export function contextWindow(choice: ModelChoice): number {
  if (choice.cli === "claude") return /\[1m\]/.test(choice.model) ? 1_000_000 : 200_000;
  if (choice.cli === "agy") return 1_000_000;
  return choice.cli === "codex" ? 272_000 : 128_000;
}
