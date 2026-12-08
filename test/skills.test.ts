import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROLES } from "../src/main/roles";
import { skillsProblem, writeRoleFiles } from "../src/main/skills";
import { makeSkills, temp } from "./helpers";

describe("role files", () => {
  const out = temp();
  writeRoleFiles(makeSkills(), out);

  it("AC-30 builds one file per role with the app section, and no pentest", () => {
    const files = readdirSync(out).filter((f) => f.endsWith(".md"));
    expect(files.sort()).toEqual(ROLES.map((r) => `${r}.md`).sort());
    for (const file of files) {
      const text = readFileSync(join(out, file), "utf8");
      for (const ending of ["`@role:", "`Verdict:", "`Part:", "`Needs owner:", "`Issue: #N`", "`PR: #N`"]) {
        expect(text, `${file} ${ending}`).toContain(ending);
      }
      expect(text).toContain("overrides");
    }
  });

  it("joins the shared skills and turns local links into names", () => {
    const text = readFileSync(join(out, "po.md"), "utf8");
    expect(text).toContain("Be honest.");
    expect(text).toContain("[web](https://x.test/a)");
    expect(text).not.toContain("](../");
    expect(text).not.toMatch(/^name: /m);
  });

  it("builds cyber-security from the cybersecurity skill and gives it to code-reviewer", () => {
    expect(readFileSync(join(out, "code-reviewer.md"), "utf8")).toContain("# cyber-security");
  });

  it("copies the devops script beside its role file", () => {
    expect(existsSync(join(out, "devops/health.py"))).toBe(true);
  });

  it("says what is wrong with a folder that holds no role skills", () => {
    expect(skillsProblem(temp())).toContain("pm");
    expect(skillsProblem(makeSkills())).toBe("");
  });
});
