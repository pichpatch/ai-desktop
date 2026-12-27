// A short index of your other installed skills: your personal skills and your enabled Claude
// plugins. Roles read it only when they need something their role file does not cover. The app
// writes it itself, with no model. docs/plan.md section 5.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { parse } from "yaml";
import { isRole } from "./roles";

const NAME_MAX = 80;
const ENTRY_MAX = 300;
const LINE_NAMES_MAX = 200;
// Your delivery-team skills: the role files already hold what roles need of them. `launcher` is the
// PM of a plain CLI session; in the app the chat routes, so no role is pointed to it.
const LEFT_OUT = /^(my-|_shared$|pm-cli$|launcher$|issue-review$|pr-review$|workflows$)/;

interface Skill {
  name: string;
  about: string;
  path: string;
}

/** Text from a skill file as one safe line. Test: test/team-skill-index.test.ts */
function oneLine(value: unknown, max: number): string {
  // Control and separator characters (Unicode classes Cc, Zl, Zp) and runs of space become one space.
  return typeof value === "string" ? value.replace(/[\s\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim().slice(0, max) : "";
}

/** A group's file name: small letters, digits and dashes, or "". Test: test/team-skill-index.test.ts */
function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40).replace(/^-+|-+$/g, "");
}

/** The skills directly inside a folder; unreadable ones are skipped. `inside` limits where a file may really be. Test: test/team-skill-index.test.ts */
function skillsIn(folder: string, inside?: string): Skill[] {
  let names: string[];
  try {
    names = readdirSync(folder).sort();
  } catch {
    return [];
  }
  return names.flatMap((entry): Skill[] => {
    const path = join(folder, entry, "SKILL.md");
    // A folder name can hold any character; one that could break its line is skipped.
    if (LEFT_OUT.test(entry) || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(path)) return [];
    // A team command's skill: only your own message starts a command, so no role is pointed to it.
    if (existsSync(join(folder, entry, "command.yaml"))) return [];
    try {
      // statSync follows links: most personal skills are links.
      if (realpathSync(path).split(sep).join("/").includes("/skills/workflows/") || !statSync(path).isFile() || (inside && !realpathSync(path).startsWith(inside))) return [];
      const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(path, "utf8").slice(0, 8000))?.[1];
      let meta: { name?: unknown; description?: unknown } = {};
      try {
        meta = (front && (parse(front) as typeof meta)) || {};
      } catch {
        // Front matter that cannot be read: the folder name is enough.
      }
      return [{ name: oneLine(meta.name, NAME_MAX) || oneLine(entry, NAME_MAX), about: oneLine(meta.description, ENTRY_MAX), path }];
    } catch {
      return [];
    }
  });
}

/** A JSON file, or an empty object. Test: test/team-skill-index.test.ts */
function json(file: string): any {
  try {
    return JSON.parse(readFileSync(file, "utf8")) ?? {};
  } catch {
    return {};
  }
}

/** The skills of each enabled plugin installed for your user. Test: test/team-skill-index.test.ts */
function plugins(home: string): { key: string; name: string; skills: Skill[] }[] {
  const root = join(home, ".claude", "plugins");
  if (!existsSync(root)) return [];
  const inside = realpathSync(root) + sep;
  // Only this one setting is read; the file's other values are neither kept nor written.
  const enabled = json(join(home, ".claude", "settings.json")).enabledPlugins ?? {};
  const installed = json(join(root, "installed_plugins.json")).plugins ?? {};
  return Object.keys(installed)
    .sort()
    .flatMap((key) => {
      if (enabled[key] === false) return [];
      const install = (Array.isArray(installed[key]) ? installed[key] : []).find((i: any) => i?.scope === "user" && typeof i.installPath === "string");
      try {
        if (!install || !(realpathSync(install.installPath) + sep).startsWith(inside)) return [];
      } catch {
        return [];
      }
      return [{ key, name: key.split("@")[0], skills: skillsIn(join(install.installPath, "skills"), inside) }];
    });
}

/** One skill as one line: name and path first, so a cut shortens only the description. Test: test/team-skill-index.test.ts */
function entryLines({ name, about, path }: Skill): string[] {
  const head = `- ${name} (${path})`;
  // A path too long to show whole is no use.
  return head.length > ENTRY_MAX ? [] : [`${head}: ${about}`.slice(0, ENTRY_MAX)];
}

/** Writes a file only when its content differs. Side effect: writes it. Test: test/team-skill-index.test.ts */
function writeChanged(file: string, text: string): void {
  if (existsSync(file) && readFileSync(file, "utf8") === text) return;
  writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

/**
 * Writes `{out}/index.md` and `{out}/index/{group}.md` from the skills under `home`, without the
 * plugins in `hidden`. Side effects:
 * writes and removes files in `out`. Test: test/team-skill-index.test.ts
 */
export function buildSkillIndex(home: string, out: string, hidden: string[] = []): void {
  const folder = join(out, "index");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const taken = new Set<string>();
  const lines: string[] = [];
  // A role's own skill, installed for your user, is already in its role file.
  const personal = skillsIn(join(home, ".claude", "skills")).filter((s) => !isRole(basename(dirname(s.path))));
  for (const { name, skills } of [{ name: "personal", skills: personal }, ...plugins(home).filter((p) => !hidden.includes(p.key))]) {
    const base = slug(name);
    if (!base || !skills.length) continue;
    let group = base;
    for (let n = 2; taken.has(group); n++) group = `${base}-${n}`;
    taken.add(group);
    const file = join(folder, `${group}.md`);
    writeChanged(file, [`# Skills: ${group}`, "", ...skills.flatMap(entryLines), ""].join("\n"));
    lines.push(`- ${group} (${file}): ${skills.map((s) => s.name).join(", ").slice(0, LINE_NAMES_MAX)}`.slice(0, ENTRY_MAX));
  }
  for (const entry of readdirSync(folder)) if (!taken.has(entry.replace(/\.md$/, ""))) rmSync(join(folder, entry), { force: true, recursive: true });
  writeChanged(join(out, "index.md"), ["# Installed skills", "", "Open a group's file only when you need one of its skills.", "", ...lines, ""].join("\n"));
}
