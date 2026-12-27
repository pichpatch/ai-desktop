// The app's own files in ~/.ai-desktop: projects, sessions and their YAML. Only you can read
// them. A file is written to a temporary name and then renamed, so a crash leaves it whole.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { parse, stringify } from "yaml";
import { contextDir, ownFiles } from "./context";
import { allRoles, customName, isRole, MAX_MODELS, modelList, ROLES } from "./roles";
import type { RoleText } from "./skills";
import { codexAgentFile, defaultSubAgents, subAgentList } from "./sub-agents";

// Names the app uses itself beside the project folders.
const RESERVED = ["skills", "commands", "accounts", "roles", "plug-in"];
const SKILL_MAX = 60_000;
const SESSION = /^session-\d+$/;
/** The session id of the project's own chat, and its folder. It is not a feature. */
export const PROJECT_CHAT = "project";
const PROJECT_FOLDER = "project-chat";

/** A folder name from any text: small latin letters, digits and dashes. Test: test/team-files.test.ts */
function slug(text: string): string {
  const name = text.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40).replace(/^-+|-+$/g, "");
  return name || "project";
}

export class Store {
  readonly root: string;

  /** Side effect: creates the app folder, readable by you only. Test: test/team-files.test.ts */
  constructor(root: string) {
    this.root = root;
    mkdirSync(root, { recursive: true, mode: 0o700 });
    chmodSync(root, 0o700);
  }

  /** A YAML file's value, `fallback` when it does not exist; throws when unreadable. Test: test/team-files.test.ts */
  read<T>(file: string, fallback: T): T {
    if (!existsSync(file)) return fallback;
    try {
      return (parse(readFileSync(file, "utf8")) ?? fallback) as T;
    } catch (error) {
      // Never fall back here: the next write would replace what is in the file.
      throw new Error(`Cannot read ${file}: ${error instanceof Error ? error.message.split("\n")[0] : error}`);
    }
  }

  /** A text file the app built. Checked by: pnpm smoke:team. */
  readText(file: string): string {
    return readFileSync(file, "utf8");
  }

  /** Writes a YAML file whole. Side effect: writes the file. Test: test/team-files.test.ts */
  write(file: string, value: unknown): void {
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, stringify(value), { mode: 0o600 });
    renameSync(temporary, file);
  }

  /** Where the dev-team skills are read from. Test: test/team-files.test.ts */
  skillsFolder(): string {
    const saved = this.read<{ skillsFolder?: unknown }>(join(this.root, "settings.yaml"), {}).skillsFolder;
    return typeof saved === "string" && saved ? saved : join(homedir(), "Documents/code/dev-team/skills");
  }

  /** Remembers the skills folder. Side effect: writes settings.yaml. Checked by: pnpm smoke:team. */
  setSkillsFolder(skillsFolder: string): void {
    const file = join(this.root, "settings.yaml");
    this.write(file, { ...this.read<object>(file, {}), skillsFolder });
  }

  /** A value of settings.yaml. */
  private setting(name: string): any {
    return this.read<Record<string, unknown>>(join(this.root, "settings.yaml"), {})[name];
  }

  /** Side effect: writes settings.yaml, keeping its other values. */
  private setSetting(name: string, value: unknown): void {
    const file = join(this.root, "settings.yaml");
    this.write(file, { ...this.read<object>(file, {}), [name]: value });
  }

  /** The models you chose for new features, by role; checked as config.yaml is. Test: test/team-accounts.test.ts */
  defaultModels(): Record<string, ModelChoice[]> {
    const saved = this.setting("models") ?? {};
    return Object.fromEntries(
      allRoles().flatMap((role) => {
        const models = modelList(saved[role]);
        return models.length ? [[role, models]] : [];
      }),
    );
  }

  /** Saves a role's models for new features. Side effect: writes settings.yaml. Test: test/team-accounts.test.ts */
  setDefaultModels(role: string, models: unknown): void {
    const valid = modelList(models, Infinity);
    if (!isRole(role) || !valid.length) throw new Error("A role needs at least one model");
    if (valid.length > MAX_MODELS) throw new Error(`A role has one primary agent and at most ${MAX_MODELS - 1} fallbacks`);
    this.setSetting("models", { ...this.defaultModels(), [role]: valid });
  }

  /** The names of your own roles, by name. Test: test/team-roles.test.ts */
  customRoles(): string[] {
    const folder = join(this.root, "roles");
    if (!existsSync(folder)) return [];
    return readdirSync(folder)
      .filter((file) => file.endsWith(".md") && customName(file.slice(0, -3)))
      .map((file) => file.slice(0, -3))
      .sort();
  }

  /** Where the app keeps its copy of a role: the skill, and how it keeps documents. */
  private roleFile(name: string, part: "" | ".docs"): string {
    return join(this.root, "roles", `${name}${part}.md`);
  }

  /** The app's copy of a role, or undefined when it has none. Test: test/team-roles.test.ts */
  role(name: string): RoleText | undefined {
    const read = (part: "" | ".docs") => (existsSync(this.roleFile(name, part)) ? readFileSync(this.roleFile(name, part), "utf8").trim() : "");
    const skill = read("");
    return skill ? { skill, docs: read(".docs") } : undefined;
  }

  /** Every role the app has a copy of: the built-in ones, then yours. Test: test/team-roles.test.ts */
  roleTexts(): ({ name: string } & RoleText)[] {
    return [...ROLES, ...this.customRoles()].flatMap((name) => {
      const text = this.role(name);
      return text ? [{ name, ...text }] : [];
    });
  }

  /** Writes the app's copy of a role. Side effect: writes roles/. Test: test/team-roles.test.ts */
  writeRole(name: string, { skill, docs }: RoleText): void {
    mkdirSync(join(this.root, "roles"), { recursive: true, mode: 0o700 });
    writeFileSync(this.roleFile(name, ""), `${skill.trim()}\n`, { mode: 0o600 });
    if (docs.trim()) writeFileSync(this.roleFile(name, ".docs"), `${docs.trim()}\n`, { mode: 0o600 });
    else rmSync(this.roleFile(name, ".docs"), { force: true });
  }

  private agentsFile(name: string): string {
    return join(this.root, "roles", `${name}.agents.yaml`);
  }

  /** A role's sub-agents: your list, or the template until you save one. A damaged file gives none. Test: test/team-roles.test.ts */
  subAgents(role: string): SubAgent[] {
    const file = this.agentsFile(role);
    if (!isRole(role)) return [];
    try {
      const read = existsSync(file) ? subAgentList(this.read<unknown>(file, [])) : { list: defaultSubAgents(role) };
      return "list" in read ? read.list : [];
    } catch {
      return [];
    }
  }

  /** Saves a role's sub-agents; returns why not, else "". Side effect: writes roles/. Test: test/team-roles.test.ts */
  saveSubAgents(role: string, values: unknown): string {
    if (!isRole(role)) return "Unknown role.";
    const read = subAgentList(values);
    if ("why" in read) return read.why;
    mkdirSync(join(this.root, "roles"), { recursive: true, mode: 0o700 });
    this.write(this.agentsFile(role), read.list);
    return "";
  }

  /** A role's sub-agents with the config files Codex reads them from. Side effect: writes roles/{role}.codex/. */
  codexSubAgents(role: string): (SubAgent & { file: string })[] {
    const list = this.subAgents(role);
    if (!list.length) return [];
    const folder = join(this.root, "roles", `${role}.codex`);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    return list.map((agent) => {
      const file = join(folder, `${agent.name}.toml`);
      writeFileSync(file, codexAgentFile(agent), { mode: 0o600 });
      return { ...agent, file };
    });
  }

  /**
   * Saves a new role (`editing` is "") or the role named `editing`, which one of yours may rename;
   * returns why not, else "". Side effect: writes files. Test: test/team-roles.test.ts
   */
  saveRole(name: string, skill: string, docs: string, editing: string): string {
    const builtIn = (ROLES as readonly string[]).includes(editing);
    if (builtIn && name !== editing) return "A built-in role keeps its name.";
    if (!builtIn) {
      if (!customName(name)) return "A role name has small letters and dashes, starts with a letter, and is not a name the app uses.";
      if (editing && !this.customRoles().includes(editing)) return `There is no role named ${editing}.`;
      if (name !== editing && this.customRoles().includes(name)) return `There is already a role named ${name}.`;
    }
    if (!skill.trim()) return "Write the role's skill.";
    if (skill.length + docs.length > SKILL_MAX) return `A role's skill and documents have at most ${SKILL_MAX.toLocaleString("en-US")} characters together.`;
    if (editing && name !== editing) this.renameRole(editing, name);
    this.writeRole(name, { skill, docs });
    return "";
  }

  /** Changes every feature's config of every project; a damaged file is left as it is. */
  private eachConfig(change: (config: { roles?: Record<string, unknown>; sessions?: Record<string, unknown>; members?: unknown }, dir: string) => void): void {
    for (const project of this.projects()) {
      for (const session of [...project.sessions, PROJECT_FOLDER]) {
        const dir = join(this.root, project.id, session);
        const file = join(dir, "config.yaml");
        try {
          if (!existsSync(file)) continue;
          const config = this.read<Parameters<typeof change>[0]>(file, {});
          change(config, dir);
          this.write(file, config);
        } catch {
          // A damaged file of one feature does not keep the role.
        }
      }
    }
  }

  /**
   * Moves a role's own memory files to its new name. A file that came with the repository stays
   * where it is: moved, git would no longer know it and it would be read as the role's own.
   */
  private moveMemory(directory: string, from: string, to: string): void {
    const source = contextDir(directory, from);
    const target = contextDir(directory, to);
    const own = ownFiles(directory, from);
    try {
      if (!own.length || existsSync(target)) return;
      mkdirSync(target);
      for (const name of own) renameSync(join(source, name), join(target, name));
      if (!readdirSync(source).length) rmdirSync(source);
    } catch {
      // What could not be moved stays under the old name.
    }
  }

  /** Ends a role's CLI sessions in every feature, so its next call starts from what it is given now. Side effect: writes configs. */
  endSessions(role: string): void {
    this.eachConfig((config) => {
      for (const key of Object.keys(config.sessions ?? {})) if (key === role || key.startsWith(`${role} `)) delete config.sessions![key];
    });
  }

  /**
   * Gives a role of yours another name everywhere the app knows it. Its documents folders stay;
   * its memory in `.AI/` follows the name, so it is not lost. Its CLI sessions end, since they
   * were told the old name. Side effect: renames and writes files.
   */
  private renameRole(from: string, to: string): void {
    const move = <T>(record: Record<string, T> | undefined) => {
      if (!record || !(from in record)) return;
      record[to] = record[from];
      delete record[from];
    };
    const models = this.defaultModels();
    move(models);
    if (this.setting("models")) this.setSetting("models", models);
    for (const project of this.projects()) {
      const folders = this.docsFolders(project.id);
      if (from in folders) {
        move(folders);
        this.writeDocsFolders(project.id, folders);
      }
      this.moveMemory(project.directory, from, to);
    }
    this.eachConfig((config, dir) => {
      move(config.roles);
      for (const key of Object.keys(config.sessions ?? {})) if (key === from || key.startsWith(`${from} `)) delete config.sessions![key];
      if (Array.isArray(config.members)) config.members = config.members.map((member) => (member === from ? to : member));
      if (existsSync(join(dir, `${from}.yaml`))) renameSync(join(dir, `${from}.yaml`), join(dir, `${to}.yaml`));
    });
    if (existsSync(this.agentsFile(from))) renameSync(this.agentsFile(from), this.agentsFile(to));
    rmSync(join(this.root, "roles", `${from}.codex`), { recursive: true, force: true });
    renameSync(this.roleFile(from, ""), this.roleFile(to, ""));
    if (existsSync(this.roleFile(from, ".docs"))) renameSync(this.roleFile(from, ".docs"), this.roleFile(to, ".docs"));
  }

  /**
   * Removes a role of yours, with its models and every feature's session of it, so a later role of
   * the same name starts new. The project's files stay. Side effect: removes and writes files.
   * Test: test/team-roles.test.ts
   */
  removeRole(name: string): void {
    if (!this.customRoles().includes(name)) return;
    const models = this.defaultModels();
    delete models[name];
    if (this.setting("models")) this.setSetting("models", models);
    for (const project of this.projects()) {
      const folders = this.docsFolders(project.id);
      if (name in folders) {
        delete folders[name];
        this.writeDocsFolders(project.id, folders);
      }
    }
    this.eachConfig((config) => {
      delete config.roles?.[name];
      for (const key of Object.keys(config.sessions ?? {})) if (key === name || key.startsWith(`${name} `)) delete config.sessions![key];
      if (Array.isArray(config.members)) config.members = config.members.filter((member) => member !== name);
    });
    rmSync(this.roleFile(name, ""), { force: true });
    rmSync(this.roleFile(name, ".docs"), { force: true });
    rmSync(this.agentsFile(name), { force: true });
    rmSync(join(this.root, "roles", `${name}.codex`), { recursive: true, force: true });
  }

  /** Each role's documents folder in a project, as a path inside it. Test: test/team-roles.test.ts */
  docsFolders(project: string): Record<string, string> {
    let saved: unknown;
    try {
      saved = this.read<{ docs?: unknown }>(join(this.root, project, "project.yaml"), {}).docs;
    } catch {
      return {};
    }
    // Only paths that stay inside the project, whatever the file says.
    const inside = (path: unknown) => typeof path === "string" && !!path && !isAbsolute(path) && !path.split(/[\\/]/).includes("..");
    return Object.fromEntries(Object.entries(saved ?? {}).filter(([, path]) => inside(path))) as Record<string, string>;
  }

  private writeDocsFolders(project: string, docs: Record<string, string>): void {
    const file = join(this.root, project, "project.yaml");
    this.write(file, { ...this.read<object>(file, {}), docs });
  }

  /** Saves a role's documents folder in a project. Side effect: writes project.yaml. Test: test/team-roles.test.ts */
  setDocsFolder(project: string, role: string, folder: string): void {
    if (!this.projects().some((p) => p.id === project)) throw new Error("Unknown project");
    this.writeDocsFolders(project, { ...this.docsFolders(project), [role]: folder });
  }

  /** Makes a project folder and returns its name. Side effect: writes project.yaml. Test: test/team-files.test.ts */
  createProject(name: string, brief: string, directory: string): string {
    const base = slug(name);
    let id = base;
    for (let n = 2; RESERVED.includes(id) || existsSync(join(this.root, id)); n++) id = `${base}-${n}`;
    mkdirSync(join(this.root, id), { mode: 0o700 });
    this.write(join(this.root, id, "project.yaml"), { name: name.trim() || id, directory, brief });
    return id;
  }

  /** Every project with its sessions, in folder order. Test: test/team-files.test.ts */
  projects(): ProjectView[] {
    return readdirSync(this.root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(this.root, entry.name, "project.yaml")))
      .map((entry) => {
        const dir = join(this.root, entry.name);
        let data: Partial<ProjectView>;
        try {
          data = this.read<Partial<ProjectView>>(join(dir, "project.yaml"), {});
        } catch {
          // One damaged project must not hide the others.
          data = { name: `${entry.name} (project.yaml cannot be read)` };
        }
        const sessions = readdirSync(dir)
          .filter((n) => SESSION.test(n))
          .sort((a, b) => Number(a.slice(8)) - Number(b.slice(8)));
        return {
          id: entry.name,
          name: String(data.name ?? entry.name),
          directory: String(data.directory ?? ""),
          brief: String(data.brief ?? ""),
          sessions,
          titles: Object.fromEntries(sessions.map((s) => [s, this.title(join(dir, s))]).filter(([, title]) => title)),
        };
      });
  }

  /** Makes the next session folder of a project. Side effect: creates it. Test: test/team-files.test.ts */
  createSession(project: string): string {
    const found = this.projects().find((p) => p.id === project);
    if (!found) throw new Error("Unknown project");
    const next = Math.max(0, ...found.sessions.map((s) => Number(s.slice(8)))) + 1;
    mkdirSync(join(this.root, project, `session-${next}`), { mode: 0o700 });
    return `session-${next}`;
  }

  /** The name you gave a feature, "" when it has none or the file cannot be read. */
  private title(dir: string): string {
    try {
      const name = this.read<{ name?: unknown }>(join(dir, "feature.yaml"), {}).name;
      return typeof name === "string" ? name.slice(0, 60) : "";
    } catch {
      return "";
    }
  }

  /** Names a feature; an empty name gives it its number back. Side effect: writes feature.yaml. Test: test/team-files.test.ts */
  renameSession(project: string, session: string, name: string): void {
    this.write(join(this.sessionDir(project, session), "feature.yaml"), { name: name.replace(/\s+/g, " ").trim().slice(0, 60) });
  }

  /** Deletes a feature's folder with everything the app kept for it. Side effect: removes files. Test: test/team-files.test.ts */
  deleteSession(project: string, session: string): void {
    if (session === PROJECT_CHAT) throw new Error("The project chat stays with its project.");
    rmSync(this.sessionDir(project, session), { recursive: true, force: true });
  }

  /** The folder of an existing session; throws for any other name. Test: test/team-files.test.ts */
  sessionDir(project: string, session: string): string {
    const found = this.projects().find((p) => p.id === project);
    if (found && session === PROJECT_CHAT) {
      const dir = join(this.root, project, PROJECT_FOLDER);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      return dir;
    }
    if (!found?.sessions.includes(session)) throw new Error("Unknown session");
    return join(this.root, project, session);
  }
}
