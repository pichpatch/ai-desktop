// Builds one complete file per role from the app's own copy of it (its skill, how it keeps
// documents) with the app's section at the end; reads that copy from a dev-team skills folder.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { allRoles, mayCall, ROLES } from "./roles";

/** The file of a role's skills folder that says how it keeps its documents. */
export const DOCS = "docs.md";

export interface RoleText {
  skill: string;
  docs: string;
}

const LINK = /\[([^\]]*)\]\(([^)\s]+)\)/g;

/** A skill's text without its front matter. Test: test/team-files.test.ts */
function read(file: string): string {
  // Git on Windows can check the files out with other line ends.
  return readFileSync(file, "utf8").replace(/\r\n/g, "\n").replace(/^---\n[\s\S]*?\n---\n/, "").trim();
}

/**
 * Replaces the links of one skill file: a link to a role becomes its name, any other local link
 * becomes its words. Test: test/team-files.test.ts
 */
function unlink(text: string, file: string, source: string): string {
  return text.replace(LINK, (whole, words: string, target: string) => {
    if (/^[a-z]+:/i.test(target)) return whole;
    const path = resolve(dirname(file), target.split("#")[0] || file);
    const isSkill = basename(path) === "SKILL.md" && dirname(dirname(path)) === source;
    const role = isSkill ? ROLES.find((r) => r === dirname(path).slice(source.length + 1)) : undefined;
    return role ? `\`${role}\`` : words;
  });
}

/** The section that tells a role how this app works. Test: test/team-files.test.ts */
function appSection(role: string, index: string): string {
  const asks = allRoles().filter((other) => mayCall(role, other));
  return [
    "## AI Desktop",
    "",
    "This section overrides anything above about how roles are started, loaded or reported to.",
    "",
    `- You are \`${role}\`, running as your own program inside the AI Desktop app. Your role's own skills are all in this text.`,
    "- Do not start sub-agents for other roles or run another AI's command line.",
    `- Other installed skills are listed in ${index}. Read it only when your role needs something this text does not cover, then read just that skill's file.`,
    `- To give another role work, end your reply with one line per request: \`@role: request\`. You may ask: ${asks.join(", ")}.` +
      " The app runs each in that role's own session and calls you again with their answers.",
    "- To ask another role a question, use the `team_ask` tool (to, question, refs): the app has a copy of that role's session answer, and it changes nothing. Quote the line that is the problem as file#section and give two options.",
    "  After calling it, end your turn and say you are waiting: the app brings each answer as your next message, tagged `Topic N`. When you have what you need, call `team_done` with that topic number.",
    "  When the app asks you for an answer on a topic, you are a consultant: answer from your role's domain, change nothing, and ask no one; when told the topic is finished, call `team_outcome`.",
    "- Report in your skill's own report format. The app shows your reply to the owner.",
    "- Your task names your documents folder in this project and the other roles'. Folder paths written above are defaults only: use those. Read other roles' documents; write only in your own folder, except for a part of another role's file that your own rules give you.",
    "- Follow the app assignment for push and PR ownership. Only qa pushes a new branch and opens its PR, ready for review; dev pushes only fixes to a PR that is open. End questions with Result: waiting for user. Never push to the default branch, merge or deploy.",
    "",
    "The app reads these endings, and only at the end of your final reply. Use each only when it applies:",
    "`@role:` request, `Verdict:` accept or concerns, `Part:` the part a concern is about,",
    "`Needs owner:` reason, `Issue: #N`, `PR: #N`.",
  ].join("\n");
}

/**
 * A built-in role as the skills folder has it now: its skill and its document rules, or
 * undefined when the folder lacks it. Other Markdown files beside them belong to the skill: the
 * app sends one text, so each follows the skill under its file name. Test: test/team-files.test.ts
 */
export function readRole(sourceFolder: string, role: string): RoleText | undefined {
  const source = resolve(sourceFolder);
  const file = join(source, role, "SKILL.md");
  if (!existsSync(file)) return undefined;
  const docsFile = join(source, role, DOCS);
  const docs = existsSync(docsFile) ? unlink(read(docsFile), docsFile, source) : "";
  let skill = read(file);
  // With its own document rules, the skill's pointer to them would only repeat them.
  if (docs) skill = skill.replace(/^## Documents\n[\s\S]*?(?=^## |(?![\s\S]))/m, "");
  // Links are not followed: only files that really are in the role's folder.
  const others = readdirSync(join(source, role), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md") && entry.name !== "SKILL.md" && entry.name !== DOCS)
    .map((entry) => entry.name)
    .sort()
    .map((name) => `## File: ${name}\n\n${unlink(read(join(source, role, name)), join(source, role, name), source)}`);
  return { skill: [unlink(skill, file, source).trim(), ...others].join("\n\n"), docs };
}

/** Writes one role file whole. */
function writeRole(out: string, role: string, { skill, docs }: RoleText): void {
  const text = [skill, docs, appSection(role, join(out, "index.md"))].filter(Boolean).join("\n\n");
  const temporary = join(out, `${role}.md.tmp`);
  writeFileSync(temporary, `${text}\n`, { mode: 0o600 });
  renameSync(temporary, join(out, `${role}.md`));
}

/**
 * Writes `{out}/{role}.md` for `roles`, and `compact.md` when the skills folder has one.
 * Side effect: writes into `out`. Test: test/team-files.test.ts
 */
export function buildSkills(sourceFolder: string, out: string, roles: ({ name: string } & RoleText)[]): void {
  mkdirSync(out, { recursive: true, mode: 0o700 });
  for (const role of roles) writeRole(out, role.name, role);
  // What compaction keeps may be written in a skill of its own; without one the app has a default.
  const compact = join(resolve(sourceFolder), "compact", "SKILL.md");
  if (existsSync(compact)) writeFileSync(join(out, "compact.md"), `${read(compact)}\n`, { mode: 0o600 });
  else rmSync(join(out, "compact.md"), { force: true });
}
