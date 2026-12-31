// The roles (four built in, and your own), who may ask whom, and each role's default model.
// `pentest` is a command, not a role.
import { ACCOUNT_ID } from "./accounts";

export const ROLES = ["dev", "design", "qa", "cybersecurity"] as const;

/**
 * The first tier: the role a chat message with no `@role` goes to. It answers, or asks the others,
 * and it sums up a `/discuss`.
 */
export const LEAD = "design";

/**
 * The role a command asks its own questions about the work: a yes or no about the change, a summary
 * of a discussion or of a review that did not agree. The command files give `dev` the brief and the fixes.
 */
export const BUILDER = "dev";

let custom = (): string[] => [];

/** Where your own roles are read from; the app sets it once. Test: test/team-roles.test.ts */
export function nameRoles(lookup: () => string[]): void {
  custom = lookup;
}

/** The built-in roles, then yours. Test: test/team-roles.test.ts */
export function allRoles(): string[] {
  return [...ROLES, ...custom()];
}

/** Whether there is a role of this name. Test: test/team-parse.test.ts */
export function isRole(name: string): boolean {
  return allRoles().includes(name);
}

/** A name of your own role: it is typed after `@` and names files. */
export const ROLE_NAME = /^[a-z][a-z-]{0,29}$/;

// Names the app uses for something else: senders of a message, and files beside a role's own.
const TAKEN = new Set<string>([
  ...ROLES, "you", "app", "command", "participant", "chosen", "compact", "index",
  "config", "queue", "sessions", "topics", "usage", "tokens", "conversation", "feature", "lifecycle",
]);

/** Whether a name may be a role of yours. Test: test/team-roles.test.ts */
export function customName(name: string): boolean {
  return ROLE_NAME.test(name) && !TAKEN.has(name);
}

/** Whether an agent's `@` may run that role: any role but itself. Test: test/team-engine.test.ts */
export function mayCall(from: string, to: string): boolean {
  return isRole(from) && isRole(to) && from !== to;
}

const claude = (model: string): ModelChoice => ({ cli: "claude", model, effort: "medium" });
const codex = (model: string): ModelChoice => ({ cli: "codex", model, effort: "medium" });

/** A role has a primary agent and at most three fallbacks. */
export const MAX_MODELS = 4;

/** A new session's agents for a role: the primary first, then its fallbacks. Test: test/team-engine.test.ts */
export function defaultModels(role: string): ModelChoice[] {
  switch (role) {
    case "design": return [codex("gpt-6.3-astra")];
    case "cybersecurity": return [codex("gpt-6.2-sol")];
    case "qa": return [{ cli: "opencode", model: "opencode-go/hy4-flash", effort: "" }];
    default: return [claude("claude-sonnet-5-5")];
  }
}

/**
 * A model entry that is safe to pass to a CLI, or undefined. Model names become program
 * arguments, so one may not start with "-". Test: test/team-engine.test.ts
 */
export function validChoice(value: unknown): ModelChoice | undefined {
  const { cli, account } = (value ?? {}) as Partial<ModelChoice>;
  let { model, effort } = (value ?? {}) as Partial<ModelChoice>;
  // Models come from six places only: claude, codex, agy, and OpenCode's `opencode-go/`, `anthropic/` and `openai/`.
  if (cli !== "claude" && cli !== "codex" && cli !== "opencode" && cli !== "agy") return undefined;
  if (typeof model !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._/:-]{0,99}$/.test(model)) return undefined;
  if (cli === "opencode" && !/^(opencode-go|anthropic|openai)\//.test(model)) return undefined;
  if (typeof effort !== "string" || !/^[a-z]{0,10}$/.test(effort)) return undefined;
  // `agy models` lists a name per effort, and agy refuses such a name with another `--effort`.
  const level = cli === "agy" ? /^(.+)-(low|medium|high|xhigh|max)$/.exec(model) : null;
  if (level) [, model, effort] = level;
  if (account === undefined || account === null || account === "") return { cli, model, effort };
  // A bad account id must not turn into your own sign-in: it stays, and matches no account.
  return { cli, model, effort, account: typeof account === "string" && ACCOUNT_ID.test(account) ? account : "invalid" };
}

/**
 * A role's agents from saved or sent values: the valid ones, each once, the primary first, at most
 * MAX_MODELS. Test: test/team-engine.test.ts
 */
export function modelList(values: unknown, max = MAX_MODELS): ModelChoice[] {
  const list: ModelChoice[] = [];
  for (const value of Array.isArray(values) ? values : []) {
    const choice = validChoice(value);
    if (choice && !list.some((c) => choiceKey(c) === choiceKey(choice))) list.push(choice);
  }
  return list.slice(0, max);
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
 * The model's context window in tokens, for the percent the app shows. Claude says its window with
 * each reply and that is used; until then, and for the others, it is assumed: Claude 5 models and
 * `[1m]` names 1M (also through OpenCode), older Claude 200k, Codex 272k (also OpenAI's through OpenCode), OpenCode's own 128k.
 * Test: test/team-sessions.test.ts
 */
export function contextWindow(choice: ModelChoice): number {
  const claude = choice.cli === "claude" || (choice.cli === "opencode" && choice.model.startsWith("anthropic/"));
  if (claude) return /\[1m\]|claude-(fable|opus|sonnet|haiku)-5/.test(choice.model) ? 1_000_000 : 200_000;
  return choice.cli === "codex" || choice.model.startsWith("openai/") ? 272_000 : 128_000;
}
