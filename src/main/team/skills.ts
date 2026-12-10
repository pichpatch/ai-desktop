// Builds one complete file per role from the dev-team skills folder: the role's skill, the
// shared skills it loads, and the app's own section at the end.
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { mayCall, ROLES } from "./roles";

/** The skills folder's name for a role. Test: test/team-files.test.ts */
function folderOf(role: string): string {
  return role === "cyber-security" ? "cybersecurity" : role;
}

/** The role a skills folder belongs to, if any. Test: test/team-files.test.ts */
function roleOf(folder: string): string | undefined {
  return ROLES.find((role) => folderOf(role) === folder);
}

const LINK = /\[([^\]]*)\]\(([^)\s]+)\)/g;

/** A skill's text without its front matter. Test: test/team-files.test.ts */
function read(file: string): string {
  return readFileSync(file, "utf8").replace(/^---\n[\s\S]*?\n---\n/, "").trim();
}

/**
 * Replaces the links of one skill file: a link to a role becomes its name, a file copied beside
 * the role file becomes its path, any other local link becomes its words. Test: test/team-files.test.ts
 */
function unlink(text: string, file: string, source: string, copied: Map<string, string>): string {
  return text.replace(LINK, (whole, words: string, target: string) => {
    if (/^[a-z]+:/i.test(target)) return whole;
    const path = resolve(dirname(file), target.split("#")[0] || file);
    const isSkill = path.endsWith("/SKILL.md") && dirname(dirname(path)) === source;
    const role = isSkill ? roleOf(dirname(path).slice(source.length + 1)) : undefined;
    if (role) return `\`${role}\``;
    return copied.has(path) ? `[${words}](${copied.get(path)})` : words;
  });
}

/** The section that tells a role how this app works. Test: test/team-files.test.ts */
function appSection(role: string, index: string): string {
  const asks = ROLES.filter((other) => mayCall(role, other));
  return [
    "## AI Desktop",
    "",
    "This section overrides anything above about how roles are started, loaded or reported to.",
    "",
    `- You are \`${role}\`, running as your own program inside the AI Desktop app. Your role's own skills are all in this text.`,
    "- Do not start sub-agents for other roles or run another AI's command line.",
    `- Other installed skills are listed in ${index}. Read it only when your role needs something this text does not cover, then read just that skill's file.`,
    asks.length
      ? `- To ask another role, end your reply with one line per request: \`@role: request\`. You may ask: ${asks.join(", ")}.` +
        " The app runs them and calls you again with their answers."
      : "- You ask no other role. Finish your work and report; whoever asked you reads your reply.",
    "- When a problem is not yours to settle, ask the role that owns it with the `team_ask` tool (to, question, refs). Quote the line that is the problem as file#section and give two options.",
    "  After calling it, end your turn and say you are waiting: the app brings each answer as your next message, tagged `Topic N`. When you have what you need, call `team_done` with that topic number.",
    "  When the app asks you for an answer on a topic, you are a consultant: answer from your role's domain, change nothing, and ask no one; when told the topic is finished, call `team_outcome`.",
    "- Report in your skill's own report format. The app shows your reply to the owner.",
    "- You may push a branch and open a pull request. Never push to the default branch, merge or deploy.",
    "",
    "The app reads these endings, and only at the end of your final reply. Use each only when it applies:",
    "`@role:` request, `Verdict:` accept or concerns, `Part:` the part a concern is about,",
    "`Needs owner:` reason, `Issue: #N`, `PR: #N`.",
  ].join("\n");
}

/**
 * Writes `{out}/{role}.md` for all 16 roles. Side effect: writes into `out`. Throws, naming the
 * file, when the source folder is not a dev-team skills folder. Test: test/team-files.test.ts
 */
export function buildSkills(sourceFolder: string, out: string): void {
  const source = resolve(sourceFolder);
  const skill = (folder: string) => join(source, folder, "SKILL.md");
  const missing = ROLES.map((role) => skill(folderOf(role))).find((file) => !existsSync(file));
  if (missing) throw new Error(`Press "Skills folder…" and choose one with a folder per role; no ${missing}`);
  mkdirSync(out, { recursive: true, mode: 0o700 });

  // devops has a script and examples beside its skill.
  const copied = new Map<string, string>();
  cpSync(join(source, "devops"), join(out, "devops"), { recursive: true, filter: (file) => !file.endsWith("/SKILL.md") });
  for (const name of ["guide.md", "health.py", "references/report.md", "references/upstream-limits.md"]) {
    if (existsSync(join(source, "devops", name))) copied.set(join(source, "devops", name), join(out, "devops", name));
  }

  for (const role of ROLES) {
    const own = role === "code-reviewer" ? [role, "cyber-security"] : [role];
    const files = own.map((r) => skill(folderOf(r)));
    // The shared skills those files link to, each once.
    for (const file of [...files]) {
      for (const [, , target] of read(file).matchAll(LINK)) {
        const path = resolve(dirname(file), target.split("#")[0]);
        if (path.startsWith(join(source, "shared/")) && path.endsWith("/SKILL.md") && existsSync(path) && !files.includes(path)) {
          files.push(path);
        }
      }
    }
    const text = [...files.map((file) => unlink(read(file), file, source, copied)), appSection(role, join(out, "index.md"))].join("\n\n");
    const temporary = join(out, `${role}.md.tmp`);
    writeFileSync(temporary, `${text}\n`, { mode: 0o600 });
    renameSync(temporary, join(out, `${role}.md`));
  }
  // What compaction keeps is written in a skill of its own; the app only sends it.
  const compact = skill("compact");
  if (existsSync(compact)) writeFileSync(join(out, "compact.md"), `${read(compact)}\n`, { mode: 0o600 });
  else rmSync(join(out, "compact.md"), { force: true });
}
