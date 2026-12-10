// Command files: the closed schema of Issue #2, its checks with line numbers, and the defaults
// that ship with the app. A command file is data; nothing in it is executed.
import { readdirSync, readFileSync, renameSync, rmSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { isMap, isScalar, isSeq, LineCounter, parseDocument } from "yaml";
import { isRole } from "./roles";

export type Takes = "none" | "topic" | "issue" | "pr" | "target";
export type When = "ui" | "sensitive" | "new-layout" | "frontend" | "linked-issue";

export interface RoleStep {
  kind: "role";
  roles: string[];
  do: string;
  all: boolean;
  review: boolean;
  fixer?: string;
  rounds: number;
  when?: When;
}
export interface DiscussStep {
  kind: "discuss";
  who: string;
  do: string;
  rounds: number;
}
export interface AskStep {
  kind: "ask";
  question: string;
  options: { label: string; then: "continue" | "stop" }[];
}
export interface RunStep {
  kind: "run";
  command: string;
  when?: When;
}
export type Step = RoleStep | DiscussStep | AskStep | RunStep;

export interface Command {
  name: string;
  about: string;
  takes: Takes;
  requiresLabel?: string;
  otherwise?: string;
  steps: Step[];
}

/** A step ready to run: nested commands are already in place. */
export type FlatStep = Exclude<Step, RunStep> & {
  command: string;
  conditions: When[];
  /** Works on a branch or a PR: a step of a command that takes a PR or requires a label. */
  branch?: boolean;
  /** Added by the app: runs only when the leads' concerns changed code. */
  recheck?: boolean;
  /** A step of the leads' review, whose code changes are rechecked. */
  leads?: boolean;
};

export const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_DEPTH = 3;
const TAKES: Takes[] = ["none", "topic", "issue", "pr", "target"];
const WHEN: When[] = ["ui", "sensitive", "new-layout", "frontend", "linked-issue"];
const KEYS: Record<Step["kind"], string[]> = {
  role: ["role", "do", "all", "review", "fixer", "rounds", "when"],
  discuss: ["discuss", "do", "rounds"],
  ask: ["ask", "options"],
  run: ["run", "when"],
};

export const DEFAULTS: Record<string, string> = {
  issue: `name: issue
about: Take an idea to a GitHub Issue
takes: issue
steps:
  - {role: po, do: write the requirement}
  - {role: design-lead, do: write the design}
  - {role: design-tester, when: new-layout, review: true, fixer: design-lead, do: check the wireframe}
  - {role: tech-lead, do: write the technical part}
  - {role: cyber-security, when: sensitive, do: write the security requirements}
  - {role: qa-lead, do: write how it is verified}
  - ask: Review it now?
    options: [{label: Review, then: continue}, {label: Keep draft, then: stop}]
  - {run: review-issue}
`,
  "review-issue": `name: review-issue
about: Every issue reviewer checks an Issue
takes: issue
steps:
  - {role: issue-reviewer, all: true, review: true, fixer: owner-of-part, do: review the Issue}
`,
  implement: `name: implement
about: Build an Issue that is ready to implement
takes: issue
requires_label: ready to implement
otherwise: issue
steps:
  - {role: design, when: ui, do: draw the screens}
  - {role: dev, do: build it}
  - {role: qa, do: verify it and open a draft PR}
  - {role: code-reviewer, all: true, review: true, fixer: dev, do: review the PR}
  - {run: review-pr}
`,
  "review-pr": `name: review-pr
about: The leads check a PR against what they specified
takes: pr
steps:
  - {role: [tech-lead, qa-lead, design-lead], when: linked-issue, review: true, fixer: dev, do: check the PR against what you specified}
  - {role: cyber-security, when: sensitive, review: true, fixer: dev, do: check security}
  - {role: design-tester, when: frontend, review: true, fixer: dev, do: "check the screens, component consistency and cosmetics"}
`,
  brainstorm: `name: brainstorm
about: Several models discuss a topic until they agree
takes: topic
steps:
  - {discuss: chosen, do: discuss the topic}
`,
  pentest: `name: pentest
about: Every security model tests and discusses
takes: target
steps:
  - {discuss: cyber-security, do: test the target and discuss the findings}
`,
};

/** A refused command file; the message starts with the line. */
export class Refused extends Error {
  constructor(line: number, reason: string) {
    super(`line ${line}: ${reason}`);
  }
}

/** One command from its YAML text; throws Refused for anything outside the schema. Test: test/team-commands.test.ts */
export function parseCommand(text: string, expected?: string): Command {
  const lines = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lines });
  const broken = doc.errors[0];
  if (broken) throw new Refused(broken.linePos?.[0].line ?? 1, broken.message.split("\n")[0]);
  const at = (node: any): number => (node?.range ? lines.linePos(node.range[0]).line : 1);
  const refuse = (node: any, reason: string): never => {
    throw new Refused(at(node), reason);
  };
  /** The map's entries by key, refusing unknown keys. Test: test/team-commands.test.ts */
  const entries = (node: any, allowed: string[], what: string): Map<string, any> => {
    if (!isMap(node)) refuse(node, `${what} must be a set of "key: value" lines`);
    const found = new Map<string, any>();
    for (const pair of (node as any).items) {
      const key = String(pair.key?.value ?? pair.key);
      if (!allowed.includes(key)) refuse(pair.key, `unknown key "${key}" in ${what}`);
      found.set(key, pair.value ?? pair.key);
    }
    return found;
  };
  const text_ = (node: any, what: string): string => {
    if (!isScalar(node) || typeof node.value !== "string" || !node.value.trim()) refuse(node, `${what} must be text`);
    return ((node as any).value as string).trim();
  };
  const oneOf = <T extends string>(node: any, values: readonly T[], what: string): T => {
    const value = text_(node, what) as T;
    if (!values.includes(value)) refuse(node, `${what} must be one of ${values.join(", ")}, not "${value}"`);
    return value;
  };
  const role = (node: any): string => {
    const value = text_(node, "a role");
    if (!isRole(value)) refuse(node, `unknown role "${value}"`);
    return value;
  };
  const flag = (node: any, what: string): boolean => {
    if (node === undefined) return false;
    if (!isScalar(node) || typeof node.value !== "boolean") refuse(node, `${what} must be true or false`);
    return (node as any).value;
  };
  const rounds = (node: any): number => {
    if (node === undefined) return MAX_DEPTH;
    const value = isScalar(node) ? node.value : undefined;
    if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 3) refuse(node, "rounds must be 1, 2 or 3");
    return value as number;
  };

  const top = entries(doc.contents, ["name", "about", "takes", "requires_label", "otherwise", "steps"], "the command");
  const need = (map: Map<string, any>, key: string, node: any): any => map.get(key) ?? refuse(node, `"${key}" is missing`);
  const name = text_(need(top, "name", doc.contents), "name");
  if (!NAME.test(name)) refuse(top.get("name"), "name may have small letters, digits and dashes only");
  if (name === "discuss" || name === "decide") refuse(top.get("name"), `/${name} is built into the app; use another name`);
  if (expected && name !== expected) refuse(top.get("name"), `name must be "${expected}", the file's name`);
  const about = text_(need(top, "about", doc.contents), "about");
  const takes = top.has("takes") ? oneOf(top.get("takes"), TAKES, "takes") : "none";
  if (top.has("requires_label") !== top.has("otherwise")) refuse(doc.contents, "requires_label and otherwise go together");

  const list = need(top, "steps", doc.contents);
  if (!isSeq(list) || !list.items.length || list.items.length > 20) refuse(list, "steps must be a list of 1 to 20 steps");

  const steps = (list as any).items.map((node: any): Step => {
    if (!isMap(node)) refuse(node, "a step must be a set of keys");
    const kinds = (["role", "discuss", "ask", "run"] as const).filter((k) => (node as any).has(k));
    if (kinds.length !== 1) refuse(node, "a step has exactly one of role, discuss, ask or run");
    const kind = kinds[0];
    const step = entries(node, KEYS[kind], `a ${kind} step`);
    const when = step.has("when") ? oneOf(step.get("when"), WHEN, "when") : undefined;
    if (kind === "run") {
      const command = text_(step.get("run"), "run");
      return { kind, command, when };
    }
    if (kind === "ask") {
      const options = need(step, "options", node);
      if (!isSeq(options) || !options.items.length) refuse(options, "options must be a list");
      return {
        kind,
        question: text_(step.get("ask"), "ask"),
        options: (options as any).items.map((item: any) => {
          const option = entries(item, ["label", "then"], "an option");
          const label = text_(need(option, "label", item), "label");
          return { label, then: oneOf(need(option, "then", item), ["continue", "stop"] as const, "then") };
        }),
      };
    }
    const do_ = text_(need(step, "do", node), "do");
    if (kind === "discuss") {
      const who = text_(step.get("discuss"), "discuss");
      if (who !== "chosen" && !isRole(who)) refuse(step.get("discuss"), `discuss takes "chosen" or a role, not "${who}"`);
      return { kind, who, do: do_, rounds: rounds(step.get("rounds")) };
    }
    const named = step.get("role");
    const roles = isSeq(named) ? (named as any).items.map(role) : [role(named)];
    if (!roles.length) refuse(named, "role needs at least one role");
    const review = flag(step.get("review"), "review");
    let fixer: string | undefined;
    if (step.has("fixer")) {
      const value = text_(step.get("fixer"), "fixer");
      if (value !== "owner-of-part" && !isRole(value)) refuse(step.get("fixer"), `unknown role "${value}"`);
      fixer = value;
    }
    if (review && !fixer) refuse(node, "a review step needs a fixer");
    // Fixed in the app: a reviewer role's verdict always comes from every model, at least 2 of them.
    const reviewer = roles.find((r: string) => r === "issue-reviewer" || r === "code-reviewer");
    if (review && reviewer && !flag(step.get("all"), "all")) refuse(node, `a review by ${reviewer} needs "all: true"`);
    if (!review && (fixer || step.has("rounds"))) refuse(node, "fixer and rounds belong to a review step");
    return { kind, roles, do: do_, all: flag(step.get("all"), "all"), review, fixer, rounds: rounds(step.get("rounds")), when };
  });

  // Fixed in the app: /pentest always has a target to confirm before its security discussion.
  const security = steps.some((s: Step) => s.kind === "discuss" && s.who === "cyber-security");
  if (name === "pentest" && (takes !== "target" || !security)) {
    refuse(top.get("name"), 'pentest keeps "takes: target" and a "discuss: cyber-security" step');
  }

  const command: Command = { name, about, takes, steps };
  if (top.has("otherwise")) {
    command.requiresLabel = text_(top.get("requires_label"), "requires_label");
    command.otherwise = text_(top.get("otherwise"), "otherwise");
  }
  return command;
}

/**
 * Why a set of commands cannot be used together: a missing target, a cycle or a chain deeper
 * than 3, naming the command that has it. Test: test/team-commands.test.ts
 */
export function chainProblem(name: string, commands: Map<string, Command>, seen: string[] = []): string {
  const command = commands.get(name);
  if (!command) return `${seen.at(-1) ?? name}: there is no command "${name}"`;
  if (seen.includes(name)) return `${seen[0]}: "${name}" is run again inside itself (${[...seen, name].join(" → ")})`;
  if (seen.length > MAX_DEPTH) return `${seen[0]}: commands run each other more than ${MAX_DEPTH} deep (${[...seen, name].join(" → ")})`;
  const targets = command.steps.flatMap((step) => (step.kind === "run" ? [step.command] : []));
  if (command.otherwise) targets.push(command.otherwise);
  for (const target of targets) {
    const problem = chainProblem(target, commands, [...seen, name]);
    if (problem) return problem;
  }
  return "";
}

/** The line of the step or key that names a command, for a chain error. Test: test/team-commands.test.ts */
function lineOfTarget(text: string): number {
  const index = text.split("\n").findIndex((line) => /\b(run|otherwise)\s*:/.test(line));
  return index < 0 ? 1 : index + 1;
}

export interface Loaded {
  commands: Map<string, Command>;
  /** Why a file in the folder was refused, by command name. */
  refused: Map<string, string>;
}

/**
 * The defaults with the owner's files over them. A refused file removes its command until it is
 * fixed, so an old default never runs in its place. Side effect: reads files. Test: test/team-commands.test.ts
 */
export function loadCommands(folder: string): Loaded {
  const texts = new Map(Object.entries(DEFAULTS));
  if (existsSync(folder)) {
    for (const file of readdirSync(folder)) {
      const name = file.slice(0, -5);
      if (file.endsWith(".yaml") && NAME.test(name)) texts.set(name, readFileSync(join(folder, file), "utf8"));
    }
  }
  const commands = new Map<string, Command>();
  const refused = new Map<string, string>();
  for (const [name, text] of texts) {
    try {
      commands.set(name, parseCommand(text, name));
    } catch (error) {
      refused.set(name, (error as Error).message);
    }
  }
  // Removing one command can break another that runs it, so repeat until nothing changes.
  for (let changed = true; changed; ) {
    changed = false;
    for (const name of [...commands.keys()]) {
      const problem = chainProblem(name, commands);
      if (!problem) continue;
      refused.set(name, `line ${lineOfTarget(texts.get(name)!)}: ${problem}`);
      commands.delete(name);
      changed = true;
    }
  }
  return { commands, refused };
}

/** Saves the owner's command file after the same checks as loading. Side effect: writes it. Test: test/team-commands.test.ts */
export function saveCommand(folder: string, name: string, text: string): void {
  if (!NAME.test(name)) throw new Refused(1, "name may have small letters, digits and dashes only");
  const command = parseCommand(text, name);
  const { commands } = loadCommands(folder);
  commands.set(name, command);
  for (const other of commands.keys()) {
    const problem = chainProblem(other, commands);
    if (problem) throw new Refused(lineOfTarget(text), problem);
  }
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, `${name}.yaml`);
  writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

/** What the Commands screen lists: every command by name, whether or not it can be used. Test: test/team-commands.test.ts */
export function commandList(folder: string): CommandFile[] {
  const { refused } = loadCommands(folder);
  const names = new Set(Object.keys(DEFAULTS));
  if (existsSync(folder)) {
    for (const file of readdirSync(folder)) {
      if (file.endsWith(".yaml") && NAME.test(file.slice(0, -5))) names.add(file.slice(0, -5));
    }
  }
  return [...names].map((name) => {
    const own = join(folder, `${name}.yaml`);
    const custom = existsSync(own);
    const text = custom ? readFileSync(own, "utf8") : DEFAULTS[name];
    return { name, text, custom, builtin: Object.hasOwn(DEFAULTS, name), refused: refused.get(name) ?? "" };
  });
}

/**
 * Removes your file: a default goes back to how it shipped, your own command is gone. Refused
 * while another command runs it. Side effect: deletes the file. Test: test/team-commands.test.ts
 */
export function removeCommand(folder: string, name: string): void {
  if (!NAME.test(name)) return;
  if (!Object.hasOwn(DEFAULTS, name)) {
    const { commands } = loadCommands(folder);
    const user = [...commands.values()].find(
      (c) => c.name !== name && (c.otherwise === name || c.steps.some((step) => step.kind === "run" && step.command === name)),
    );
    if (user) throw new Error(`/${user.name} runs /${name}. Change it first.`);
  }
  rmSync(join(folder, `${name}.yaml`), { force: true });
}

/** The command's steps with `run` targets in place, as they were at start. Test: test/team-commands.test.ts */
export function flatten(name: string, commands: Map<string, Command>, conditions: When[] = []): FlatStep[] {
  const command = commands.get(name)!;
  const branch = !!command.requiresLabel || command.takes === "pr";
  const steps = command.steps.flatMap((step): FlatStep[] => {
    const all = "when" in step && step.when ? [...conditions, step.when] : conditions;
    if (step.kind === "run") return flatten(step.command, commands, all);
    return [{ ...step, command: name, conditions: all, branch, leads: command.takes === "pr" }];
  });
  // Fixed in the app: code the leads' concerns changed goes back to the code reviewers.
  if (command.takes === "pr") {
    steps.push({
      kind: "role",
      roles: ["code-reviewer"],
      do: "review what was changed after the leads' review",
      all: true,
      review: true,
      fixer: "dev",
      rounds: 3,
      command: name,
      conditions,
      branch: true,
      recheck: true,
    });
  }
  return steps;
}
