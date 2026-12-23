// Command files: the closed schema of Issue #2, its checks with line numbers, and the defaults
// that ship with the app. A command file is data; nothing in it is executed.
import { readdirSync, readFileSync, renameSync, rmSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { isMap, isScalar, isSeq, LineCounter, parseDocument } from "yaml";
import { isRole } from "./roles";

export type Takes = "none" | "topic" | "issue" | "pr" | "target";
export type When = "ui" | "sensitive" | "new-layout" | "frontend" | "linked-issue" | "no-issue" | "security" | "screen";

export interface RoleStep {
  kind: "role";
  roles: string[];
  do: string;
  all: boolean;
  fresh?: boolean;
  include?: Record<string, When>;
  once?: boolean;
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
  /** Its roles work in a checkout of a new branch, and it ends in a PR. */
  branch?: boolean;
  steps: Step[];
}

/** A step ready to run: nested commands are already in place. */
export type FlatStep = Exclude<Step, RunStep> & {
  command: string;
  conditions: When[];
  /** Works on a branch or a PR: a step of a command that takes a PR or requires a label. */
  branch?: boolean;
};

export const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_DEPTH = 3;
const TAKES: Takes[] = ["none", "topic", "issue", "pr", "target"];
const WHEN: When[] = ["ui", "sensitive", "new-layout", "frontend", "linked-issue", "no-issue", "security", "screen"];
const KEYS: Record<Step["kind"], string[]> = {
  role: ["role", "do", "all", "fresh", "include", "once", "review", "fixer", "rounds", "when"],
  discuss: ["discuss", "do", "rounds"],
  ask: ["ask", "options"],
  run: ["run", "when"],
};

// What every writing step of /my-doc says: the role's own Documents part names the files and the folder.
const DOC_SCOPE = "Scope: the feature the owner's request names, or every document of the project when it names none.";
const DOC_WRITE = [
  DOC_SCOPE,
  "Read the code and the existing documents first, wherever they are in the repository. What you write must be true of the code today; mark what you cannot confirm as Unknown and never guess.",
  "Rewrite or create every document your Documents rules list, in your documents folder. A document that is already in your folder is rewritten in place: keep what is still true and remove what is not.",
  "Leave every document outside the roles' folders where it is, such as the record of one past change: code and open branches may point to it. Use it as a source and link to it; never move, rename or delete it.",
  "Every file starts with the template block of your Documents rules, with today's date in updated and this branch's starting commit in verified, has the sections those rules give it, and is listed in its folder's README.md with the words a reader would search for.",
  "Write so that a question is answered by reading the index and one document: each rule once, in one sentence, with its name in code.",
  "Change only documents: no code, test or configuration. Leave other roles' documents to them. Commit your documents. Never push.",
].join(" ");

export const DEFAULTS: Record<string, string> = {
  issue: `name: issue
about: Take an idea to a GitHub Issue
takes: issue
steps:
  - {role: dev, do: "Confirm the requirement with the user. Check for duplicates. Create a draft Issue from your template with AC- lines, or resume the named draft. Ask design for the wireframe and cybersecurity for SEC- requirements when your skill says so."}
  - ask: Review it now?
    options: [{label: Review, then: continue}, {label: Keep draft, then: stop}]
  - {run: review-issue}
`,
  "review-issue": `name: review-issue
about: Review the current Issue body with a fresh reviewer
takes: issue
steps:
  - {role: qa, fresh: true, review: true, fixer: dev, do: "Read the whole Issue body without comments. Check that it can be built and that every AC- line can be tested. Post one comment with incorrect or missing AC- lines. Never edit the Issue."}
`,
  implement: `name: implement
about: Build a ready Issue or a confirmed brief
takes: issue
requires_label: ready-to-implement
otherwise: issue
steps:
  - {role: dev, when: no-issue, do: "Confirm the purpose, the requirement and the AC- lines with the user before building. Reply with the confirmed brief and its AC- lines. Never create an Issue."}
  - {role: design, when: ui, do: "Build the components and stories this work needs first and commit them. Ask the user to approve a new layout. Never push."}
  - {role: dev, do: "Build with tests and commit. Never push or open the PR. Ask design for any missing component."}
  - {role: qa, review: true, fixer: dev, do: "Test and review only this change against its AC- lines. On recheck rerun the failed and affected cases only. Accept only when it passed."}
  - {role: cybersecurity, when: sensitive, review: true, fixer: dev, do: "Review this change against its SEC- requirements. Accept only with no blocking finding."}
  - {role: qa, do: "Run the push check, push the branch and open the PR ready for review, not as a draft, with the brief, the AC- lines with their results and your verdict. Report the PR number."}
`,
  "review-pr": `name: review-pr
about: Review together and offer one full test
takes: pr
steps:
  - role: [qa, cybersecurity, design]
    include: {cybersecurity: security, design: screen}
    fresh: true
    review: true
    fixer: dev
    do: "Review this PR in your own domain: qa tests the change and reviews the code, cybersecurity reviews its security, design reviews the changed screens. Post one comment. Never merge."
  - ask: Run the full test once on this reviewed commit?
    options: [{label: Run full test, then: continue}, {label: Skip full test, then: stop}]
  - {role: qa, once: true, do: "Run the full suite once. Comment the result on the PR. List failed cases and end with Verdict: concerns on failures or Verdict: accept on success."}
`,
  brainstorm: `name: brainstorm
about: Several models discuss a topic until they agree
takes: topic
steps:
  - {discuss: chosen, do: discuss the topic}
`,
  "my-doc": `name: my-doc
about: Rewrite the project's documents so they are true today and ready for every role
branch: true
steps:
  - {role: design, do: "Write your README.md first, with every feature under its kebab-case name, then glossary.md: the other roles take feature names and words from them. ${DOC_WRITE}"}
  - {role: dev, do: "Take feature names from design's README.md. Cover each feature, each endpoint, each external provider and the infrastructure, and leave the Security section of an API document to cybersecurity. Keep the project's root README.md true and linked to each role's documents folder. ${DOC_WRITE}"}
  - {role: cybersecurity, do: "Take feature names from design's README.md. Also write the Security section of each API document in dev's folder, and nothing else there. ${DOC_WRITE}"}
  - {role: qa, do: "Take feature names from design's README.md and trace each acceptance criterion to its test case. Mark a case nobody ran as not run. ${DOC_WRITE}"}
  - role: [design, dev, cybersecurity, qa]
    do: "The other roles have written theirs. ${DOC_SCOPE} Check your own documents folder again: every file has the whole template block, every file is listed in its folder's README.md, every link leads to a file that exists, and feature names match design's README.md. Fix and commit what is yours. Never push."
  - {role: qa, do: "${DOC_SCOPE} Check all the documents folders the same way, and that this branch changed only documents. Change nothing in another role's folder. Then run the push check, push the branch and open the PR ready for review, not as a draft, with the scope, what each role rewrote, what is still Unknown and what is still wrong with its owner. Report the PR number."}
`,
  pentest: `name: pentest
about: Record security findings in the git-ignored .pentest folder
takes: target
steps:
  - {role: cybersecurity, do: "First make sure the project's .gitignore has a .pentest/ line, adding it if missing. Write each confirmed finding, with how to reproduce it, in .pentest/ in the project folder, one file per finding, never in an Issue, a PR, a commit or any other file: it shows how to attack the application. No secrets or personal data. Give the user the file names. Do not review or implement fixes."}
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

  const top = entries(doc.contents, ["name", "about", "takes", "requires_label", "otherwise", "branch", "steps"], "the command");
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
    const fresh = flag(step.get("fresh"), "fresh");
    const once = flag(step.get("once"), "once");
    const include: Record<string, When> = {};
    if (step.has("include")) {
      for (const [name, value] of entries(step.get("include"), roles, "include")) include[name] = oneOf(value, WHEN, "include");
    }
    if (step.has("include") && !fresh) refuse(node, "include needs fresh reviewers");
    if ((fresh || step.has("include")) && !review) refuse(node, "fresh and include need a review");
    if (once && (review || roles.length !== 1)) refuse(node, "once requires one non-review role");
    if (!review && (fixer || step.has("rounds"))) refuse(node, "fixer and rounds belong to a review step");
    return { kind, roles, ...(fresh ? { fresh } : {}), ...(once ? { once } : {}), ...(step.has("include") ? { include } : {}), do: do_, all: flag(step.get("all"), "all"), review, fixer, rounds: rounds(step.get("rounds")), when };
  });

  // Fixed in the app: /pentest always has a target to confirm before its security discussion.
  const security = steps.some((s: Step) => (s.kind === "discuss" && s.who === "cybersecurity") || (s.kind === "role" && s.roles.includes("cybersecurity")));
  if (name === "pentest" && (takes !== "target" || !security)) {
    refuse(top.get("name"), 'pentest keeps "takes: target" and a cybersecurity step');
  }

  const command: Command = { name, about, takes, steps };
  if (flag(top.get("branch"), "branch")) command.branch = true;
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

/** The file of a command's folder in a skills folder that holds the command itself. */
export const COMMAND_FILE = "command.yaml";

/** The commands a skills folder holds, by name: `{name}/command.yaml`. Side effect: reads files. Test: test/team-commands.test.ts */
export function folderCommands(skillsFolder: string): Map<string, string> {
  const found = new Map<string, string>();
  if (!existsSync(skillsFolder)) return found;
  for (const entry of readdirSync(skillsFolder, { withFileTypes: true })) {
    const file = join(skillsFolder, entry.name, COMMAND_FILE);
    if (entry.isDirectory() && NAME.test(entry.name) && existsSync(file)) found.set(entry.name, readFileSync(file, "utf8"));
  }
  return found;
}

/** The text a command has in the app now: your file, else the default, else "". Test: test/team-commands.test.ts */
export function commandText(folder: string, name: string): string {
  const own = join(folder, `${name}.yaml`);
  return existsSync(own) ? readFileSync(own, "utf8") : (DEFAULTS[name] ?? "");
}

/**
 * Takes one command from a skills folder: your file is replaced, or removed when the folder's text
 * is the default. Throws Refused for a file outside the schema. Side effect: writes or removes it.
 * Test: test/team-commands.test.ts
 */
export function takeCommand(folder: string, name: string, text: string): void {
  if (text.trim() !== (DEFAULTS[name] ?? "").trim()) return saveCommand(folder, name, text);
  parseCommand(text, name);
  rmSync(join(folder, `${name}.yaml`), { force: true });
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
  const branch = !!command.requiresLabel || command.takes === "pr" || !!command.branch;
  const steps = command.steps.flatMap((step): FlatStep[] => {
    const all = "when" in step && step.when ? [...conditions, step.when] : conditions;
    if (step.kind === "run") return flatten(step.command, commands, all);
    return [{ ...step, command: name, conditions: all, branch }];
  });
  return steps;
}
