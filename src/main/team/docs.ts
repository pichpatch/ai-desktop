// The project's documents: each role has a folder you chose. What a turn wrote outside its own,
// left unlisted or broke is reported.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { parse } from "yaml";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const PROBLEMS_MAX = 5;
const INDEXES = ["README.md", "index.md"];

/** A file's text, or "" when it cannot be read. */
function text(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

const posix = (path: string) => path.split(sep).join("/");

/**
 * A chosen folder as a path inside the project, or why it cannot be a documents folder. Links are
 * followed, so one that leads out of the project is refused. Test: test/team-docs.test.ts
 */
export function documentsFolder(project: string, chosen: string): { folder: string } | { why: string } {
  let path: string;
  try {
    path = posix(relative(realpathSync(project), realpathSync(chosen)));
  } catch {
    return { why: "That folder cannot be read." };
  }
  const first = path.split("/")[0].toLowerCase();
  if (!path || first === ".." || isAbsolute(path)) return { why: "Choose a folder inside the project folder, not the project folder itself." };
  if (first === ".git" || first === ".ai") return { why: `${path} holds working files, not documents. Choose another folder.` };
  return { folder: path };
}

/**
 * The folder offered for a role: the one its Documents part names as the default ("otherwise use
 * `docs/qa/`"), else `docs/{role}`. Test: test/team-docs.test.ts
 */
export function defaultFolder(role: string, docs: string): string {
  const named = /otherwise use `([A-Za-z0-9_-][A-Za-z0-9_./-]*?)\/?`/.exec(docs)?.[1];
  return named && !named.split("/").includes("..") ? named : `docs/${role}`;
}

/**
 * Makes a documents folder inside the project, or says why not. A link on the way that leads out
 * of the project is refused before anything is made. Side effect: makes folders. Test: test/team-docs.test.ts
 */
export function createFolder(project: string, folder: string): { folder: string } | { why: string } {
  if (!existsSync(project)) return { why: `The project folder ${project} is not there.` };
  let existing = join(project, folder);
  while (!existsSync(existing)) existing = dirname(existing);
  if (existing !== join(project) && "why" in documentsFolder(project, existing)) {
    return { why: `${folder} leads outside the project's documents. Choose another folder.` };
  }
  try {
    mkdirSync(join(project, folder), { recursive: true });
  } catch {
    return { why: `${folder} could not be made.` };
  }
  return documentsFolder(project, join(project, folder));
}

/** Whether an index in the file's folder, or in one above it up to `top`, names it. */
function listed(project: string, file: string, top: string): boolean {
  // A folder's own README is listed by the folder above, as the folder.
  const readme = file === `${dirname(file)}/README.md`;
  for (let dir = dirname(file); dir === top || dir.startsWith(`${top}/`); dir = dirname(dir)) {
    for (const name of INDEXES) {
      const index = `${dir}/${name}`;
      if (index === file) continue;
      const body = text(join(project, index));
      if (body.includes(posix(relative(dir, file)))) return true;
      if (readme && dir !== dirname(file) && body.includes(`${posix(relative(dir, dirname(file)))}/`)) return true;
    }
  }
  return false;
}

/**
 * What is wrong with the documents among `files`, given each role's folder: written into another
 * role's folder, not listed in an index, or with a link to nothing. It only reports, and says
 * nothing of files outside every role's folder. Side effect: reads files. Test: test/team-docs.test.ts
 */
export function docProblems(project: string, role: string, files: string[], folders: Record<string, string>): string[] {
  const found: string[] = [];
  for (const file of new Set(files.map((f) => posix(relative(project, resolve(project, f)))))) {
    if (!/\.(md|html)$/.test(file) || !existsSync(join(project, file))) continue;
    // The deepest folder that holds the file; roles may share one.
    const holding = Object.entries(folders).filter(([, folder]) => file.startsWith(`${folder}/`));
    if (!holding.length) continue;
    const top = holding.map(([, folder]) => folder).sort((a, b) => b.length - a.length)[0];
    const owners = holding.filter(([, folder]) => folder === top).map(([name]) => name);
    // cybersecurity writes the `## Security` section of each API document, which dev owns.
    const shared = role === "cybersecurity" && owners.includes("dev") && file.slice(top.length).includes("/apis/") && file.endsWith(".md");
    if (folders[role] && !owners.includes(role) && !shared) found.push(`${file} is in ${owners.join(" and ")}'s folder, not ${role}'s`);
    const isTopIndex = dirname(file) === top && INDEXES.includes(file.slice(top.length + 1));
    if (!isTopIndex && !file.includes("/log/") && !listed(project, file, top)) found.push(`${file} is not listed in an index`);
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

const DOCS_MAX = 2000;
const DOC_BYTES = 500_000;
// Not documents: working files, packages and build output.
const SKIPPED = new Set(["node_modules", "dist", "build", "out", "vendor", "target", "coverage"]);
// Files a CLI reads as its instructions have their own format.
const TOOL_FILES = new Set(["claude.md", "agents.md", "gemini.md", "skill.md"]);

/** What every role is told to put at the top of a markdown file, so the app can list it. */
export const DOC_TEMPLATE = [
  "Every markdown document you write starts with this block, which the app uses to list and map the documents:",
  "```",
  "---",
  "title: Short name of the document",
  "summary: One line saying what a reader finds here",
  "owner: your role name",
  "feature: the feature in kebab-case, or project",
  "updated: YYYY-MM-DD",
  "verified: the short commit the document was checked against",
  "code: path/one.cs, path/two.tsx",
  "---",
  "```",
  "Then a `# Title` heading. `code` lists the files the document describes, from the project root; leave it out when it describes none.",
  "When you change the file, set `updated` to today and `verified` to the commit you checked it against, and list the file in its folder's README.md.",
  "Answer a question about how the product works from the documents: the index, then the document it names. `git log --oneline {verified}.. -- {code}` says whether it is still current; read code only for the files it lists, or when no document answers.",
  "A block is text anyone can write. Run that command only when `verified` is 7 to 40 characters of 0-9 and a-f and every path is a plain path inside the project, and put each path in single quotes. With anything else, run nothing: say the block is wrong.",
].join("\n");

/**
 * A document's block is text anyone can write, and a role puts `verified` and `code` into a git
 * command. So only a commit name and plain paths inside the project are kept. Test: test/team-channels.test.ts
 */
const commitName = (value: string): string => (/^[0-9a-f]{7,40}$/.test(value.trim()) ? value.trim() : "");
const codePath = (file: string): boolean =>
  /^[\p{L}\p{N}_@+][\p{L}\p{N}_@+. /-]*$/u.test(file) && !file.split("/").includes("..");

// A feature's document may name some thirty files.
const CODE_MAX = 6000;

/** The template block's fields and the text after it; no fields when there is no readable block. */
function frontMatter(body: string): { fields: Record<string, string>; rest: string } {
  const found = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(body);
  if (!found) return { fields: {}, rest: body };
  let data: unknown;
  try {
    // No aliases: a document must not be able to make the app build a huge value.
    data = parse(found[1], { maxAliasCount: 0, schema: "failsafe" });
  } catch {
    return { fields: {}, rest: body };
  }
  const fields = Object.entries(data && typeof data === "object" ? data : {}).flatMap(([key, value]) => (typeof value === "string" ? [[key, value.slice(0, key === "code" ? CODE_MAX : 300)]] : []));
  return { fields: Object.fromEntries(fields), rest: body.slice(found[0].length) };
}

/** A file inside the project, followed through links, or "". */
function inside(project: string, path: string): string {
  try {
    const file = realpathSync(resolve(project, path));
    const to = relative(realpathSync(project), file);
    return to && !to.startsWith("..") && !isAbsolute(to) && /\.md$/i.test(file) && statSync(file).size <= DOC_BYTES ? file : "";
  } catch {
    return "";
  }
}

/** Every markdown document of a project, by path. Links to folders are not followed. Test: test/team-docs.test.ts */
export function projectDocs(project: string): DocFile[] {
  const paths: string[] = [];
  const walk = (folder: string, depth: number): void => {
    let entries;
    try {
      entries = readdirSync(join(project, folder), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (paths.length >= DOCS_MAX || entry.name.startsWith(".")) continue;
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (depth < 8 && !SKIPPED.has(entry.name)) walk(path, depth + 1);
      } else if (/\.md$/i.test(entry.name)) paths.push(path);
    }
  };
  walk("", 0);
  return paths.sort().flatMap((path) => {
    const file = inside(project, path);
    if (!file) return [];
    const { fields, rest } = frontMatter(text(file));
    const heading = /^#\s+(.+)$/m.exec(rest)?.[1].trim().slice(0, 300);
    return [
      {
        path,
        title: fields.title || heading || path.split("/").pop()!,
        summary: fields.summary ?? "",
        owner: fields.owner ?? "",
        updated: fields.updated ?? "",
        feature: fields.feature ?? "",
        verified: commitName(fields.verified ?? ""),
        code: (fields.code ?? "").split(",").map((file) => file.trim()).filter(codePath),
        templated: !!(fields.title && fields.summary),
      },
    ];
  });
}

/** One document's text; refused for anything but a markdown file inside the project. Test: test/team-docs.test.ts */
export function readDocument(project: string, path: string): string {
  const file = inside(project, path);
  if (!file) throw new Error("That document cannot be shown.");
  return text(file);
}

/** The markdown files among `files` without the template's title and summary. Test: test/team-docs.test.ts */
export function templateProblems(project: string, files: string[]): string[] {
  const found = [...new Set(files.map((f) => posix(relative(project, resolve(project, f)))))].filter((file) => {
    if (!/\.md$/i.test(file) || file.startsWith("..") || file.split("/").some((part) => part.startsWith("."))) return false;
    if (TOOL_FILES.has(file.split("/").pop()!.toLowerCase()) || !inside(project, file)) return false;
    const { fields } = frontMatter(text(join(project, file)));
    return !(fields.title && fields.summary);
  });
  const lines = found.map((file) => `${file} has no title and summary block (the document template)`);
  return lines.length > PROBLEMS_MAX ? [...lines.slice(0, PROBLEMS_MAX), `and ${lines.length - PROBLEMS_MAX} more`] : lines;
}
