// The project's documents, as docs-layout.md of the skills folder lays them out: who writes
// where, what a turn left unlisted or broken, and the empty folders of a new project.
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

/** The file of the skills folder that says where documents live. */
export const LAYOUT = "docs-layout.md";

/** Never committed: working material, and exploit detail. */
const IGNORED = [".AI/", "docs/security/log/"];
const PROBLEMS_MAX = 5;

/** A file's text, or "" when it cannot be read. */
function text(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/** The folders each role writes, from the layout's `| role | reads | writes |` table. Test: test/team-docs.test.ts */
export function writeAreas(layout: string): Record<string, string[]> {
  const areas: Record<string, string[]> = {};
  for (const [, role, writes] of layout.matchAll(/^\| `([a-z-]+)` \|[^|]*\|([^|]*)\|\s*$/gm)) {
    areas[role] = [...writes.matchAll(/`(docs\/[a-z0-9/-]+\/)\*\*`/g)].map((m) => m[1]);
  }
  return areas;
}

/**
 * What is wrong with the documents among `files`: written by a role that does not own them, not
 * listed in an index, or with a link to nothing. It only reports. Side effect: reads files.
 * Test: test/team-docs.test.ts
 */
export function docProblems(project: string, role: string, files: string[], layout: string): string[] {
  if (!layout) return [];
  const areas = writeAreas(layout)[role];
  const found: string[] = [];
  for (const file of new Set(files.map((f) => relative(project, resolve(project, f)).split(sep).join("/")))) {
    if (!file.startsWith("docs/") || !/\.(md|html)$/.test(file) || !existsSync(join(project, file))) continue;
    if (areas && file !== "docs/index.md" && !areas.some((area) => file.startsWith(area))) {
      found.push(`${file} is not ${role}'s to write`);
    }
    if (file !== "docs/index.md" && !file.includes("/log/") && !listed(project, file)) {
      found.push(`${file} is not listed in an index`);
    }
    if (file.endsWith(".md")) {
      for (const [, target] of text(join(project, file)).matchAll(/\]\(([^)\s#]+)[^)]*\)/g)) {
        if (!/^([a-z]+:|\/)/i.test(target) && !existsSync(resolve(project, dirname(file), target))) {
          found.push(`${file} links to ${target}, which is not there`);
        }
      }
    }
  }
  return found.length > PROBLEMS_MAX ? [...found.slice(0, PROBLEMS_MAX), `and ${found.length - PROBLEMS_MAX} more`] : found;
}

/** Whether an index in the file's folder, or in one above it, names it. */
function listed(project: string, file: string): boolean {
  for (let dir = dirname(file); dir !== "."; dir = dirname(dir)) {
    const index = `${dir}/${dir === "docs" ? "index.md" : "README.md"}`;
    // A folder's own README is listed by the folder above.
    if (index !== file && text(join(project, index)).includes(relative(dir, file).split(sep).join("/"))) return true;
    if (index !== file && file === `${dirname(file)}/README.md` && text(join(project, index)).includes(`${relative(dir, dirname(file))}/`)) return true;
  }
  return false;
}

/** Writes a file that is not there; one that is, or a link, is left alone. */
function create(file: string, content: string): boolean {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content, { flag: "wx" });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

/**
 * Makes the layout's folders with their indexes and the git-ignore lines, adding only what is
 * missing. Returns what it added. Side effect: writes into the project. Test: test/team-docs.test.ts
 */
export function setupDocs(project: string, layout: string): string[] {
  const folders = [...layout.matchAll(/^### `docs\/([a-z0-9-]+)\/`/gm)].map((m) => m[1]);
  const added: string[] = [];
  const index = ["# Documents", "", ...folders.map((f) => `- [${f}/](${f}/README.md)`), ""].join("\n");
  if (create(join(project, "docs", "index.md"), index)) added.push("docs/index.md");
  for (const folder of folders) {
    if (create(join(project, "docs", folder, "README.md"), `# ${folder}\n`)) added.push(`docs/${folder}/README.md`);
  }

  const ignore = join(project, ".gitignore");
  if (!existsSync(ignore) || lstatSync(ignore).isFile()) {
    const before = text(ignore);
    const lines = before.split("\n").map((line) => line.trim());
    const missing = IGNORED.filter((line) => !lines.includes(line));
    if (missing.length) {
      appendFileSync(ignore, `${before && !before.endsWith("\n") ? "\n" : ""}${missing.join("\n")}\n`);
      added.push(`.gitignore: ${missing.join(", ")}`);
    }
  }
  return added;
}
