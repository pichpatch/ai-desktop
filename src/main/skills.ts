// Builds one complete file per role from the dev-team skills folder (plan §5). The skills are
// only read, never edited.
import { cpSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { privateDir, writeText } from "./files";
import { mayCall, ROLES, skillName, type Role } from "./roles";

/** Why this folder cannot be used, or "" when it can. Test: test/skills.test.ts */
export function skillsProblem(folder: string): string {
  const missing = ROLES.filter((role) => !existsSync(join(folder, skillName(role), "SKILL.md")));
  return missing.length ? `The skills folder has no skill for: ${missing.join(", ")}` : "";
}

/** A skill's text without its YAML head. Test: test/skills.test.ts */
function body(file: string): string {
  return readFileSync(file, "utf8").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
}

/** The shared skills a skill links to, as files. Test: test/skills.test.ts */
function shared(folder: string, file: string): string[] {
  return [...readFileSync(file, "utf8").matchAll(/\]\(([^)#\s]+SKILL\.md)(?:#[^)]*)?\)/g)]
    .map((m) => resolve(dirname(file), m[1]))
    .filter((target) => relative(join(folder, "shared"), target).split("/")[0] !== ".." && existsSync(target));
}

/** Replaces links to local files with their words, so a role file stands alone. Test: test/skills.test.ts */
function unlink(text: string): string {
  return text.replace(/\[([^\]]*)\]\((?!https?:)[^)]*\)/g, "$1");
}

/** What the app adds to every role file; it overrides the skill. Test: test/skills.test.ts */
function appSection(role: Role): string {
  const callable = ROLES.filter((other) => mayCall(role, other));
  const asking = callable.length
    ? `You may ask: ${callable.join(", ")}. The app runs that role and gives you its answer in your next turn.`
    : "You cannot call another role. Report back in your reply; the app returns it to whoever asked.";
  return `# AI Desktop (this section overrides the skill above)

You are \`${role}\`, running inside the AI Desktop app. Where this section and a skill differ, follow this section.

- Do not load other skills or slash commands, and never start another agent, sub-agent or AI CLI yourself.
- ${asking}
- Only the owner calls \`devops\`.

The app reads these endings, each on its own line at the end of your reply:

- \`@role: request\` asks another role. Nothing else in a reply or a file starts a role.
- \`Verdict: accept\` or \`Verdict: concerns\` closes a review.
- \`Part: name\` says which part a concern is about: Business Requirement, Design, Technical, Security or QA Preparation.
- \`Needs owner: reason\` when only the owner can decide.
- \`Issue: #N\` after you create a GitHub Issue.
- \`PR: #N\` after you open a pull request.

Report in the report format of the skills above.`;
}

/** The whole text of one role's file. Test: test/skills.test.ts */
function roleFile(folder: string, role: Role): string {
  const own = join(folder, skillName(role), "SKILL.md");
  // The code reviewer also gets the security rules (plan §5).
  const extra = role === "code-reviewer" ? [join(folder, "cybersecurity", "SKILL.md")] : [];
  const files = [own, ...new Set([...extra, ...[own, ...extra].flatMap((file) => shared(folder, file))])];
  const parts = files.map((file) => unlink(body(file)));
  if (extra.length) parts[1] = `# cyber-security\n\n${parts[1]}`;
  return [...parts, appSection(role)].join("\n\n") + "\n";
}

/**
 * Writes every role file, and the devops scripts beside them. Side effect: writes under `out`;
 * throws when the folder lacks a skill. Test: test/skills.test.ts
 */
export function writeRoleFiles(folder: string, out: string): void {
  const problem = skillsProblem(folder);
  if (problem) throw new Error(problem);
  privateDir(out);
  for (const role of ROLES) writeText(join(out, `${role}.md`), roleFile(folder, role));
  const devops = join(folder, "devops");
  for (const entry of readdirSync(devops)) {
    if (entry !== "SKILL.md") cpSync(join(devops, entry), join(out, "devops", entry), { recursive: true });
  }
}
