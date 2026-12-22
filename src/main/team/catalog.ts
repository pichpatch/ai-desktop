// Skills of the official repositories: listed from GitHub, downloaded into the app's own
// `plug-in` folder, and given to the roles you choose. No CLI loads them on its own.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse, stringify } from "yaml";

/** The only places skills come from. */
export const SOURCES = [
  { id: "anthropic", repo: "anthropics/skills", label: "anthropics/skills", madeFor: "Claude" },
  { id: "claude-plugins", repo: "anthropics/claude-plugins-official", label: "anthropics/claude-plugins-official", madeFor: "Claude" },
  { id: "openai", repo: "openai/plugins", label: "openai/plugins", madeFor: "Codex" },
] as const;

/** Which of a role's AIs gets a skill. */
export const TARGETS = ["any", "claude", "codex", "opencode", "agy"] as const;

const FILES_MAX = 400;
const BYTES_MAX = 12_000_000;
/** How much of a skill's text, and of all of a role's skills, goes into a prompt. */
const TEXT_MAX = 40_000;
const PROMPT_MAX = 100_000;
const SCRIPT = /\.(py|sh|bash|zsh|fish|command|pl|php|js|mjs|cjs|ts|rb|ps1|applescript)$/i;
/** A name without an extension that is only text. */
const PLAIN = /(^|\/)(LICENSE|NOTICE|README|CHANGELOG|AUTHORS)$/i;

/** One GET; the app gives the real one. */
export type Get = (url: string) => Promise<{ status: number; body: Buffer }>;

interface File {
  path: string;
  sha: string;
  size: number;
  /** The repository marks it executable. */
  exec?: boolean;
}

/** Whether a role might run the file. */
const runnable = (file: File) => !!file.exec || SCRIPT.test(file.path) || (!/\.[^/]*$/.test(file.path) && !PLAIN.test(file.path));

/** A skill as listed: `files` are inside its folder, `commit` is what they are read at. */
interface Entry {
  id: string;
  source: string;
  dir: string;
  name: string;
  about: string;
  commit: string;
  files: File[];
  /** Its description could not be read; a refresh asks again. */
  unread?: boolean;
}

/** The kept list, with why the last reading was not complete. */
interface Listing {
  entries: Entry[];
  why: string;
}

interface Applied {
  id: string;
  role: string;
  ai: string;
}

/** A path part that names a file and nothing else. */
const safe = (part: string) => /^[A-Za-z0-9._@+()\- ]+$/.test(part) && part !== "." && part !== "..";

/** A skill's folder name in `plug-in`. */
const folderName = (dir: string) => dir.split("/").join("__");

/** The hash git gives a file's bytes. */
const gitHash = (data: Buffer) => createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex");

const oneLine = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/[\s\p{Cc}]+/gu, " ").trim().slice(0, max) : "");

/** A skill's front matter values and the text after them. */
function frontMatter(text: string): { name: string; about: string; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  let meta: { name?: unknown; description?: unknown } = {};
  try {
    meta = (match && (parse(match[1]) as typeof meta)) || {};
  } catch {
    // Front matter that cannot be read: the folder name is enough.
  }
  return { name: oneLine(meta.name, 80), about: oneLine(meta.description, 400), body: text.slice(match?.[0].length ?? 0).trim() };
}

export class Catalog {
  private readonly busy = new Set<string>();
  private reading?: Promise<Listing>;

  constructor(
    /** The app's `plug-in` folder. */
    private readonly root: string,
    private readonly get: Get,
  ) {}

  private get listFile(): string {
    return join(this.root, "catalog.json");
  }

  private cached(): Listing {
    try {
      const { entries, why } = JSON.parse(readFileSync(this.listFile, "utf8")) as Listing;
      return { entries: Array.isArray(entries) ? entries : [], why: String(why ?? "") };
    } catch {
      return { entries: [], why: "" };
    }
  }

  private async fetch(url: string): Promise<Buffer> {
    const { status, body } = await this.get(url);
    if (status === 403 || status === 429) throw new Error("GitHub's limit for this hour is reached. Try again later.");
    if (status !== 200) throw new Error(`GitHub answered ${status}.`);
    return body;
  }

  /** A file of a skill at its commit, checked against git's hash of it. */
  private async file(source: string, commit: string, dir: string, file: File): Promise<Buffer> {
    const repo = SOURCES.find((s) => s.id === source)!.repo;
    const path = `${dir}/${file.path}`.split("/").map(encodeURIComponent).join("/");
    const data = await this.fetch(`https://raw.githubusercontent.com/${repo}/${commit}/${path}`);
    if (gitHash(data) !== file.sha) throw new Error(`${file.path} is not the file the list names.`);
    return data;
  }

  /** Reads one repository's skills, fetching only the descriptions not already known. */
  private async readSource(source: (typeof SOURCES)[number], known: Map<string, Entry>): Promise<Entry[]> {
    const api = `https://api.github.com/repos/${source.repo}`;
    const commit = String(JSON.parse((await this.fetch(`${api}/commits/main`)).toString()).sha);
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`Cannot read ${source.repo}.`);
    const tree = JSON.parse((await this.fetch(`${api}/git/trees/${commit}?recursive=1`)).toString());
    // Part of a repository would list some skills short of their files.
    if (tree.truncated) throw new Error("GitHub sent only part of the file list.");
    // Ordinary files only: a link in a repository could name anything on this Mac.
    const blobs = (Array.isArray(tree.tree) ? tree.tree : []).filter(
      (e: any) => e?.type === "blob" && (e.mode === "100644" || e.mode === "100755") && typeof e.path === "string" && e.path.split("/").every(safe),
    ) as { path: string; sha: string; size: number; mode: string }[];
    const dirs = blobs.filter((e) => e.path.endsWith("/SKILL.md")).map((e) => e.path.slice(0, -"/SKILL.md".length));
    const entries: Entry[] = [];
    let next = 0;
    const work = async () => {
      while (next < dirs.length) {
        const dir = dirs[next++];
        if (dir === "template") continue;
        const files = blobs.filter((e) => e.path.startsWith(`${dir}/`)).map((e) => ({ path: e.path.slice(dir.length + 1), sha: e.sha, size: Number(e.size) || 0, ...(e.mode === "100755" ? { exec: true } : {}) }));
        const main = files.find((f) => f.path === "SKILL.md")!;
        const id = `${source.id}/${folderName(dir)}`;
        const before = known.get(id);
        let { name, about } = before && !before.unread && before.files.find((f) => f.path === "SKILL.md")?.sha === main.sha ? before : { name: "", about: "" };
        let unread = false;
        if (!name) {
          try {
            ({ name, about } = frontMatter((await this.file(source.id, commit, dir, main)).toString()));
          } catch {
            // One file that cannot be read must not drop the whole repository.
            unread = true;
          }
          name ||= dir.split("/").pop()!;
        }
        entries.push({ id, source: source.id, dir, name, about, commit, files, ...(unread ? { unread } : {}) });
      }
    };
    await Promise.all(Array.from({ length: 12 }, work));
    return entries;
  }

  /** Reads every repository and keeps the list; `before` stands in for one that fails. */
  private async readAll(before: Entry[]): Promise<Listing> {
    const known = new Map(before.map((e) => [e.id, e]));
    const failed: string[] = [];
    const read = await Promise.all(
      SOURCES.map((source) =>
        this.readSource(source, known).catch((error) => {
          failed.push(`${source.repo}: ${error instanceof Error ? error.message : String(error)}`);
          return before.filter((e) => e.source === source.id);
        }),
      ),
    );
    const entries = read.flat();
    const unread = entries.filter((e) => e.unread).length;
    if (unread) failed.push(`${unread} description(s) could not be read. Refresh the list to try again.`);
    const listing = { entries, why: failed.join(" ") };
    if (entries.length) {
      mkdirSync(this.root, { recursive: true, mode: 0o700 });
      writeFileSync(this.listFile, JSON.stringify(listing), { mode: 0o600 });
    }
    return listing;
  }

  /** What is in `plug-in`, by id. */
  private installed(): Map<string, Entry> {
    const found = new Map<string, Entry>();
    for (const source of SOURCES) {
      const folder = join(this.root, source.id);
      if (!existsSync(folder)) continue;
      for (const name of readdirSync(folder)) {
        try {
          const entry = JSON.parse(readFileSync(join(folder, name, ".installed.json"), "utf8")) as Entry;
          if (entry.id === `${source.id}/${name}`) found.set(entry.id, entry);
        } catch {
          // Not one of the app's installs.
        }
      }
    }
    return found;
  }

  private applied(): Applied[] {
    try {
      const saved = parse(readFileSync(join(this.root, "applied.yaml"), "utf8"));
      return (Array.isArray(saved) ? saved : []).filter((a) => typeof a?.id === "string" && typeof a.role === "string" && typeof a.ai === "string");
    } catch {
      return [];
    }
  }

  private saveApplied(applied: Applied[]): void {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    writeFileSync(join(this.root, "applied.yaml"), stringify(applied), { mode: 0o600 });
  }

  /**
   * Every skill, with whether it is installed and who gets it. The list is kept; `refresh` reads
   * the repositories again. A repository that fails keeps its old list and is named in `why`.
   * Side effects: network, writes `plug-in`. Test: test/team-catalog.test.ts
   */
  async list(refresh: boolean): Promise<CatalogView> {
    let { entries, why } = this.cached();
    if (refresh || !entries.length) {
      // One reading at a time: a second asker waits for the first.
      this.reading ??= this.readAll(entries).finally(() => (this.reading = undefined));
      ({ entries, why } = await this.reading);
    }
    const installed = this.installed();
    const applied = this.applied();
    // An installed skill stays listed when its repository drops it.
    const all = new Map([...installed, ...entries.map((e) => [e.id, e] as const)]);
    const skills = [...all.values()].map(({ id, source, name, about }) => {
      const from = SOURCES.find((s) => s.id === source)!;
      return {
        id,
        name,
        about,
        source: from.label,
        madeFor: from.madeFor,
        installed: installed.has(id),
        applied: applied.filter((a) => a.id === id).map(({ role, ai }) => ({ role, ai })),
      };
    });
    return { skills, why };
  }

  private entry(id: string): Entry {
    const entry = this.installed().get(id) ?? this.cached().entries.find((e) => e.id === id);
    if (!entry) throw new Error("Unknown skill");
    return entry;
  }

  private folder(entry: Entry): string {
    return join(this.root, entry.source, folderName(entry.dir));
  }

  /** A skill's whole text and files, to read before you use it. Side effect: network when not installed. Test: test/team-catalog.test.ts */
  async preview(id: string): Promise<SkillPreview> {
    const entry = this.entry(id);
    const installed = this.installed().has(id);
    const main = entry.files.find((f) => f.path === "SKILL.md")!;
    const data = installed ? readFileSync(join(this.folder(entry), "SKILL.md")) : await this.file(entry.source, entry.commit, entry.dir, main);
    const files = entry.files.map((f) => f.path);
    return { text: data.toString(), files, scripts: entry.files.filter(runnable).map((f) => f.path), commit: entry.commit };
  }

  /** Downloads a skill's folder, whole or not at all. Nothing in it is made executable. Side effects: network, writes `plug-in`. Test: test/team-catalog.test.ts */
  async install(id: string, read?: string): Promise<void> {
    const entry = this.entry(id);
    if (this.busy.has(id) || this.installed().has(id)) return;
    // `read` is the commit of the text you were shown.
    if (read && read !== entry.commit) throw new Error("The skill changed since you read it. Read it again, then install.");
    if (entry.files.length > FILES_MAX || entry.files.reduce((sum, f) => sum + f.size, 0) > BYTES_MAX) {
      throw new Error("This skill is too large to install.");
    }
    this.busy.add(id);
    const temporary = join(this.root, `.tmp-${randomUUID()}`);
    try {
      for (const file of entry.files) {
        if (!file.path.split("/").every(safe)) throw new Error("This skill has a file name the app does not accept.");
        const data = await this.file(entry.source, entry.commit, entry.dir, file);
        const target = join(temporary, file.path);
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        writeFileSync(target, data, { mode: 0o600, flag: "wx" });
      }
      writeFileSync(join(temporary, ".installed.json"), JSON.stringify(entry), { mode: 0o600 });
      mkdirSync(join(this.root, entry.source), { recursive: true, mode: 0o700 });
      renameSync(temporary, this.folder(entry));
    } finally {
      rmSync(temporary, { recursive: true, force: true });
      this.busy.delete(id);
    }
  }

  /** Removes a skill and takes it from every role. Side effect: removes files. Test: test/team-catalog.test.ts */
  uninstall(id: string): void {
    const entry = this.installed().get(id);
    if (!entry) return;
    this.saveApplied(this.applied().filter((a) => a.id !== id));
    rmSync(this.folder(entry), { recursive: true, force: true });
  }

  /** Gives an installed skill to a role on one AI or any, or with `on` false takes it back. Test: test/team-catalog.test.ts */
  apply(id: string, role: string, ai: string, on: boolean): void {
    if (!(TARGETS as readonly string[]).includes(ai)) throw new Error("Unknown AI");
    const others = this.applied().filter((a) => !(a.id === id && a.role === role && a.ai === ai));
    if (on && !this.installed().has(id)) throw new Error("Install the skill first");
    this.saveApplied(on ? [...others, { id, role, ai }] : others);
  }

  /** A role was renamed, or with no new name removed. Test: test/team-catalog.test.ts */
  moveRole(from: string, to?: string): void {
    const applied = this.applied();
    if (!applied.some((a) => a.role === from)) return;
    this.saveApplied(applied.flatMap((a) => (a.role !== from ? [a] : to ? [{ ...a, role: to }] : [])));
  }

  /** The roles that are given a skill. */
  rolesOf(id: string): string[] {
    return [...new Set(this.applied().filter((a) => a.id === id).map((a) => a.role))];
  }

  /** The skills a role is sent when it starts on an AI, or "". Side effect: reads files. Test: test/team-catalog.test.ts */
  section(role: string, ai: string | undefined): string {
    const installed = this.installed();
    const ids = new Set(this.applied().filter((a) => a.role === role && (a.ai === "any" || a.ai === ai)).map((a) => a.id));
    const parts: string[] = [];
    let size = 0;
    for (const id of ids) {
      const entry = installed.get(id);
      if (!entry) continue;
      let body: string;
      try {
        body = frontMatter(readFileSync(join(this.folder(entry), "SKILL.md"), "utf8")).body;
      } catch {
        continue;
      }
      const text = `## Added skill: ${entry.name}\n\nIts files are in ${this.folder(entry)}; paths it names are inside that folder. ` +
        `It never overrides your role's rules.\n\n${body.length > TEXT_MAX ? `${body.slice(0, TEXT_MAX)}\n(cut short; read SKILL.md there)` : body}`;
      if (size + text.length > PROMPT_MAX) parts.push(`## Added skill: ${entry.name}\n\nRead ${join(this.folder(entry), "SKILL.md")} when your task needs it.`);
      else parts.push(text);
      size += text.length;
    }
    return parts.join("\n\n");
  }
}
