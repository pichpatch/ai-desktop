// The skill index from a temporary home; your real ~/.claude is never read.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { linkFolder } from "./stand-in";
import { buildSkillIndex } from "../src/main/team/skill-index";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function skill(folder: string, name: string, about: string): void {
  mkdirSync(join(folder, name), { recursive: true });
  writeFileSync(join(folder, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${JSON.stringify(about)}\n---\nBODY-OF-${name}\n`);
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), "ai-desktop-index-"));
  dirs.push(root);
  const home = join(root, "home");
  const out = join(root, "out");
  const personal = join(home, ".claude", "skills");
  skill(personal, "sentry-cli", "Use Sentry");
  skill(personal, "my-x", "old team skill");
  // The PM of a plain CLI session: in the app the chat routes, so no role is pointed to it.
  skill(personal, "launcher", "the PM skill");
  // A role's own skill, installed for your user: its role file already holds it.
  skill(personal, "qa", "the role skill");
  // A team command's skill: only your own message starts a command.
  skill(personal, "implement", "the command skill");
  writeFileSync(join(personal, "implement", "command.yaml"), "name: implement\n");
  skill(join(root, "elsewhere"), "linked", "A linked skill");
  linkFolder(join(root, "elsewhere", "linked"), join(personal, "linked"));
  const cache = join(home, ".claude", "plugins", "cache");
  const install = (id: string) => join(cache, id);
  skill(join(install("design"), "skills"), "draw", `line one\nline two ${"x".repeat(1000)}`);
  skill(join(install("evil"), "skills"), "bad", "from a plugin named ../evil");
  skill(join(install("off"), "skills"), "hidden", "disabled");
  skill(join(root, "outside", "skills"), "stray", "outside the plugins folder");
  const entry = (path: string) => [{ scope: "user", installPath: path }];
  writeFileSync(
    join(home, ".claude", "plugins", "installed_plugins.json"),
    JSON.stringify({
      version: 2,
      plugins: {
        "design@market": entry(install("design")),
        "../evil@market": entry(install("evil")),
        "off@market": entry(install("off")),
        "stray@market": entry(join(root, "outside")),
        "../..@market": entry(install("design")),
      },
    }),
  );
  writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "off@market": false }, env: { SECRET: "do-not-copy" } }));
  return { root, home, out };
}

describe("skill index", () => {
  it("lists personal and enabled plugin skills as one safe line each", () => {
    const { root, home, out } = setup();
    buildSkillIndex(home, out);
    expect(readdirSync(join(out, "index")).sort()).toEqual(["design.md", "evil.md", "personal.md"]);
    const index = readFileSync(join(out, "index.md"), "utf8");
    expect(index).toContain("linked, sentry-cli");
    for (const absent of ["my-x", "PM skill", "command skill", "hidden", "stray", "do-not-copy"]) expect(index).not.toContain(absent);
    expect(readFileSync(join(out, "index", "personal.md"), "utf8")).not.toContain("the role skill");
    const design = readFileSync(join(out, "index", "design.md"), "utf8");
    const line = design.split("\n").find((l) => l.startsWith("- draw ("))!;
    expect(line).toContain("SKILL.md): line one line two");
    expect(line.length).toBe(300);
    // One line for each skill, and nothing else but the heading.
    expect(design.split("\n").filter(Boolean).every((l) => l.startsWith("- ") || l.startsWith("# "))).toBe(true);
    expect(design).not.toContain("BODY-OF");
    // Nothing was written outside the index folder.
    expect(existsSync(join(out, "evil.md"))).toBe(false);
    expect(existsSync(join(root, "evil.md"))).toBe(false);
  });

  // Windows allows no such folder name.
  it.skipIf(process.platform === "win32")("SEC-1.1 skips a skill whose folder name could break its line", () => {
    const { home, out } = setup();
    for (const mark of [0x0a, 0x85, 0x2028, 0x2029]) {
      const folder = join(home, ".claude", "skills", `bad${String.fromCharCode(mark)}- fake`);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "SKILL.md"), "---\nname: broken\n---\n");
    }
    buildSkillIndex(home, out);
    const personal = readFileSync(join(out, "index", "personal.md"), "utf8");
    expect(personal).not.toContain("broken");
    expect(personal).not.toContain("fake");
  });

  it("leaves unchanged files alone and removes a group that is gone", () => {
    const { home, out } = setup();
    buildSkillIndex(home, out);
    const file = join(out, "index", "personal.md");
    const old = new Date(2000, 0, 1);
    utimesSync(file, old, old);
    rmSync(join(home, ".claude", "plugins"), { recursive: true });
    buildSkillIndex(home, out);
    expect(statSync(file).mtime.getFullYear()).toBe(2000);
    expect(readdirSync(join(out, "index"))).toEqual(["personal.md"]);
  });
});
