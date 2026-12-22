// Builds one complete file per role from the dev-team skills folder: the role's skill and the
// app's own section at the end.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { LAYOUT } from "./docs";
import { allRoles, mayCall, ROLES } from "./roles";

const LINK = /\[([^\]]*)\]\(([^)\s]+)\)/g;

/** A skill's text without its front matter. Test: test/team-files.test.ts */
function read(file: string): string {
  return readFileSync(file, "utf8").replace(/^---\n[\s\S]*?\n---\n/, "").trim();
}

/**
 * Replaces the links of one skill file: a link to a role becomes its name, any other local link
 * becomes its words. Test: test/team-files.test.ts
 */
function unlink(text: string, file: string, source: string): string {
  return text.replace(LINK, (whole, words: string, target: string) => {
    if (/^[a-z]+:/i.test(target)) return whole;
    const path = resolve(dirname(file), target.split("#")[0] || file);
    const isSkill = path.endsWith("/SKILL.md") && dirname(dirname(path)) === source;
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
    "- Follow the app assignment for push and PR ownership. Only qa pushes a new branch and opens its PR, ready for review; dev pushes only fixes to a PR that is open. End questions with Result: waiting for user. Never push to the default branch, merge or deploy.",
    "",
    "The app reads these endings, and only at the end of your final reply. Use each only when it applies:",
    "`@role:` request, `Verdict:` accept or concerns, `Part:` the part a concern is about,",
    "`Needs owner:` reason, `Issue: #N`, `PR: #N`.",
  ].join("\n");
}

/** Writes one role file whole. */
function writeRole(out: string, role: string, skill: string, layout: string): void {
  const text = [skill, layout, appSection(role, join(out, "index.md"))].filter(Boolean).join("\n\n");
  const temporary = join(out, `${role}.md.tmp`);
  writeFileSync(temporary, `${text}\n`, { mode: 0o600 });
  renameSync(temporary, join(out, `${role}.md`));
}

/**
 * Writes `{out}/{role}.md` for the four roles and for `own`, your roles. Side effect: writes into `out`. Throws, naming the
 * file, when the source folder is not a dev-team skills folder. Test: test/team-files.test.ts
 */
export function buildSkills(sourceFolder: string, out: string, own: { name: string; skill: string }[] = []): void {
  const source = resolve(sourceFolder);
  const skill = (folder: string) => join(source, folder, "SKILL.md");
  const missing = ROLES.map((role) => skill(role)).find((file) => !existsSync(file));
  if (missing) throw new Error(`Press "Skills folder…" and choose one with a folder per role; no ${missing}`);
  mkdirSync(out, { recursive: true, mode: 0o700 });

  // Where documents live is written once, for every role; a folder without it has no layout.
  const shared = join(source, LAYOUT);
  const layout = existsSync(shared) ? readFileSync(shared, "utf8").trim() : "";
  if (layout) writeFileSync(join(out, LAYOUT), `${layout}\n`, { mode: 0o600 });
  else rmSync(join(out, LAYOUT), { force: true });
  for (const role of ROLES) {
    const file = skill(role);
    writeRole(out, role, unlink(read(file), file, source), layout);
  }
  for (const { name, skill: text } of own) writeRole(out, name, text, layout);
  // What compaction keeps may be written in a skill of its own; without one the app has a default.
  const compact = skill("compact");
  if (existsSync(compact)) writeFileSync(join(out, "compact.md"), `${read(compact)}\n`, { mode: 0o600 });
  else rmSync(join(out, "compact.md"), { force: true });
}
