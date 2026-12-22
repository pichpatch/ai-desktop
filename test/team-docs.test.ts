// The project's documents: who writes where, what is reported after a turn, and the empty folders.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { docProblems, setupDocs, writeAreas } from "../src/main/team/docs";

const root = mkdtempSync(join(tmpdir(), "ai-desktop-docs-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const LAYOUT = [
  "| Role | Reads first | Writes |",
  "| --- | --- | --- |",
  "| `dev` | `docs/index.md` | `docs/tech/**`, `docs/infra/**` |",
  "| `qa` | the feature | `docs/qa/**` |",
  "### `docs/tech/`",
  "### `docs/qa/`",
].join("\n");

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
  it("reads each role's folders from the table", () => {
    expect(writeAreas(LAYOUT)).toEqual({ dev: ["docs/tech/", "docs/infra/"], qa: ["docs/qa/"] });
  });

  it("says nothing of a listed document in the role's own folder, or of code", () => {
    const dir = project({
      "docs/index.md": "- [tech/](tech/README.md)",
      "docs/tech/README.md": "- [login](login.md)\n- apis/post-login.md",
      "docs/tech/login.md": "See [the API](apis/post-login.md), [site](https://example.test) and [top](#top).",
      "docs/tech/apis/post-login.md": "x",
      "src/a.ts": "x",
    });
    const files = ["docs/tech/README.md", join(dir, "docs/tech/login.md"), "docs/tech/apis/post-login.md", "src/a.ts", "docs/gone.md"];
    expect(docProblems(dir, "dev", files, LAYOUT)).toEqual([]);
  });

  it("reports another role's folder, an unlisted file and a broken link", () => {
    const dir = project({ "docs/qa/README.md": "# qa\n", "docs/qa/login.md": "[t](../tech/login.md)", "docs/index.md": "qa/" });
    expect(docProblems(dir, "dev", ["docs/qa/login.md"], LAYOUT)).toEqual([
      "docs/qa/login.md is not dev's to write",
      "docs/qa/login.md is not listed in an index",
      "docs/qa/login.md links to ../tech/login.md, which is not there",
    ]);
    expect(docProblems(dir, "dev", ["docs/qa/login.md"], "")).toEqual([]);
  });

  it("adds only what is missing, and nothing the second time", () => {
    const dir = project({ "docs/tech/README.md": "mine", ".gitignore": "dist" });
    expect(setupDocs(dir, LAYOUT)).toEqual(["docs/index.md", "docs/qa/README.md", ".gitignore: .AI/, docs/security/log/"]);
    expect(readFileSync(join(dir, "docs/tech/README.md"), "utf8")).toBe("mine");
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toBe("dist\n.AI/\ndocs/security/log/\n");
    expect(setupDocs(dir, LAYOUT)).toEqual([]);
  });
});
