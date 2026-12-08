// The 16 roles, their default models, who may call whom, and how an @ is read.
import type { ModelChoice } from "./models";

export const ROLES = [
  "pm", "po", "tech-lead", "design-lead", "qa-lead", "cyber-security", "code-reviewer", "issue-reviewer",
  "dev", "qa", "design", "devops", "design-tester", "junior-dev", "junior-qa", "junior-design",
] as const;

export type Role = (typeof ROLES)[number];

/** Roles that start without the building conversation (plan §5). */
export const REVIEWERS: readonly Role[] = ["code-reviewer", "issue-reviewer"];

/** Whether a name is one of the roles. Test: test/roles.test.ts */
export function isRole(name: unknown): name is Role {
  return (ROLES as readonly unknown[]).includes(name);
}

/** The folder of a role's skill in the dev-team skills folder. Test: test/skills.test.ts */
export function skillName(role: Role): string {
  return role === "cyber-security" ? "cybersecurity" : role;
}

const CLAUDE: Record<string, Role[]> = {
  "claude-opus-5-5": ["po", "tech-lead", "design-lead", "qa-lead", "cyber-security"],
  "claude-fable-5-2": ["code-reviewer", "issue-reviewer"],
  "claude-sonnet-5-5": ["dev", "qa", "design", "devops"],
  "claude-haiku-5-5": ["design-tester", "junior-dev", "junior-qa", "junior-design"],
};

/** A new session's model list for a role: the plan's model, then Codex. Test: test/roles.test.ts */
export function defaultModels(role: Role): ModelChoice[] {
  const claude = Object.keys(CLAUDE).find((model) => CLAUDE[model].includes(role));
  const first: ModelChoice = claude
    ? { cli: "claude", model: claude, effort: "" }
    : { cli: "opencode", model: "opencode-go/deepseek-v4.1-flash", effort: "" };
  const second = role.startsWith("junior-") ? "gpt-6-luna" : "gpt-6.2-astra";
  return [first, { cli: "codex", model: second, effort: "medium" }];
}

const JUNIOR: Partial<Record<Role, Role>> = { dev: "junior-dev", qa: "junior-qa", design: "junior-design" };

/** Whether an agent in role `from` may call `to`. Only the owner calls devops. Test: test/roles.test.ts */
export function mayCall(from: Role, to: Role): boolean {
  if (to === "devops" || to === from) return false;
  return from === "pm" || JUNIOR[from] === to;
}

// An @name that starts a word and is not a package scope or an address.
const MENTION = /(?<![\w@./`-])@([a-z][a-z-]*)(?![\w/-]|\.\w)/g;

/**
 * The roles the owner's message goes to: those it names, else pm. A message that starts with
 * an @name that is no role goes nowhere. Test: test/roles.test.ts
 */
export function ownerMentions(text: string): { roles: Role[]; unknown?: string } {
  const names = [...text.matchAll(MENTION)].map((m) => m[1]);
  const roles = [...new Set(names.filter(isRole))];
  if (roles.length) return { roles };
  const first = /^\s*@([a-z][a-z-]*)(?![\w/-])/.exec(text);
  return first ? { roles: [], unknown: first[1] } : { roles: ["pm"] };
}

export interface Request {
  role: string;
  text: string;
}

/**
 * The requests that close a reply: from the last `@role:` line, outside code, to the end, with
 * any `@role:` lines directly above it. Test: test/roles.test.ts
 */
export function replyRequests(reply: string): Request[] {
  const lines = reply.trimEnd().split("\n");
  const starts: { line: number; role: string; first: string }[] = [];
  let code = false;
  lines.forEach((line, index) => {
    if (/^\s*(```|~~~)/.test(line)) code = !code;
    const found = code ? null : /^@([a-z][a-z-]*):\s*(.*)$/.exec(line);
    if (found) starts.push({ line: index, role: found[1], first: found[2] });
  });
  if (!starts.length) return [];
  // Walk back over the lines directly above, so several requests can close one reply.
  let from = starts.length - 1;
  while (from > 0 && starts[from - 1].line === starts[from].line - 1) from--;
  return starts.slice(from).map((start, index, taken) => {
    const rest = lines.slice(start.line + 1, taken[index + 1]?.line ?? lines.length);
    return { role: start.role, text: [start.first, ...rest].join("\n").trim() };
  });
}
