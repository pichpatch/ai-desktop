// The project's documents: each role's folder, and what is reported after a turn.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { linkFolder } from "./stand-in";
import { createFolder, defaultFolder, docProblems, documentsFolder } from "../src/main/team/docs";

const root = mkdtempSync(join(tmpdir(), "ai-desktop-docs-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const FOLDERS = { dev: "docs/tech", qa: "docs/qa" };

/** A project folder holding the given files. */
function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(root, "p-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

describe("documents", () => {
  it("says nothing of a listed document in the role's own folder, or of files outside every folder", () => {
    const dir = project({
      "docs/tech/README.md": "- [login](login.md)\n- apis/post-login.md",
      "docs/tech/login.md": "See [the API](apis/post-login.md), [site](https://example.test) and [top](#top).",
      "docs/tech/apis/post-login.md": "x",
      "README.md": "[gone](gone.md)",
    });
    const files = ["docs/tech/README.md", join(dir, "docs/tech/login.md"), "docs/tech/apis/post-login.md", "README.md", "docs/gone.md"];
    expect(docProblems(dir, "dev", files, FOLDERS)).toEqual([]);
  });

  it("reports another role's folder, an unlisted file and a broken link", () => {
    const dir = project({ "docs/qa/README.md": "# qa\n", "docs/qa/login.md": "[t](../tech/login.md)" });
    expect(docProblems(dir, "dev", ["docs/qa/login.md"], FOLDERS)).toEqual([
      "docs/qa/login.md is in qa's folder, not dev's",
      "docs/qa/login.md is not listed in an index",
      "docs/qa/login.md links to ../tech/login.md, which is not there",
    ]);
    expect(docProblems(dir, "dev", ["docs/qa/login.md"], {})).toEqual([]);
  });

  it("gives a file to the deepest folder that holds it", () => {
    const dir = project({ "docs/tech/README.md": "infra/", "docs/tech/infra/README.md": "- run.md", "docs/tech/infra/run.md": "x" });
    const folders = { dev: "docs/tech", ops: "docs/tech/infra" };
    expect(docProblems(dir, "ops", ["docs/tech/infra/run.md"], folders)).toEqual([]);
    expect(docProblems(dir, "dev", ["docs/tech/infra/run.md"], folders)).toEqual(["docs/tech/infra/run.md is in ops's folder, not dev's"]);
  });

  it("lets cybersecurity write in an API document of dev's, and nowhere else there", () => {
    const dir = project({ "docs/tech/README.md": "- apis/a.md\n- login.md", "docs/tech/apis/a.md": "x", "docs/tech/login.md": "x" });
    const folders = { dev: "docs/tech", cybersecurity: "docs/security" };
    expect(docProblems(dir, "cybersecurity", ["docs/tech/apis/a.md"], folders)).toEqual([]);
    expect(docProblems(dir, "cybersecurity", ["docs/tech/login.md"], folders)).toHaveLength(1);
  });

  it("offers the default the role's documents name, and makes it inside the project only", () => {
    expect(defaultFolder("design", "use it; otherwise use `docs/business/`. More.")).toBe("docs/business");
    expect(defaultFolder("analyst", "")).toBe("docs/analyst");
    expect(defaultFolder("qa", "otherwise use `docs/../..`")).toBe("docs/qa");
    const dir = project({ "a.txt": "x" });
    expect(createFolder(dir, "docs/design")).toEqual({ folder: "docs/design" });
    expect(createFolder(dir, "docs/design")).toEqual({ folder: "docs/design" });
    const out = mkdtempSync(join(root, "out-"));
    linkFolder(out, join(dir, "away"));
    expect(createFolder(dir, "away/qa")).toHaveProperty("why");
    expect(existsSync(join(out, "qa"))).toBe(false);
    expect(createFolder(join(dir, "gone"), "docs/qa")).toHaveProperty("why");
  });

  it("takes only a folder inside the project that is not for working files", () => {
    const dir = project({ "docs/qa/a.md": "x", ".AI/qa/a.md": "x", ".git/a": "x" });
    linkFolder(root, join(dir, "out"));
    expect(documentsFolder(dir, join(dir, "docs/qa"))).toEqual({ folder: "docs/qa" });
    for (const chosen of [dir, root, join(dir, "out"), join(dir, ".AI/qa"), join(dir, ".git"), join(dir, "nowhere")]) {
      expect(documentsFolder(dir, chosen)).toHaveProperty("why");
    }
  });
});
