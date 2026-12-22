// The app's own files in ~/.ai-desktop: projects, sessions and their YAML. Only you can read
// them. A file is written to a temporary name and then renamed, so a crash leaves it whole.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { allRoles, customName, isRole, MAX_MODELS, modelList } from "./roles";

// Names the app uses itself beside the project folders.
const RESERVED = ["skills", "commands", "accounts", "roles"];
const SKILL_MAX = 60_000;
const SESSION = /^session-\d+$/;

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

  /** Your own roles with the skill you wrote for each. Test: test/team-roles.test.ts */
  roleSkills(): { name: string; skill: string }[] {
    return this.customRoles().map((name) => ({ name, skill: readFileSync(join(this.root, "roles", `${name}.md`), "utf8").trim() }));
  }

  /** Saves a new role, or with `editing` an existing one's skill; returns why not, else "". Side effect: writes roles/. Test: test/team-roles.test.ts */
  saveRole(name: string, skill: string, editing: boolean): string {
    if (!customName(name)) return "A role name has small letters and dashes, starts with a letter, and is not a name the app uses.";
    if (this.customRoles().includes(name) !== editing) return editing ? `There is no role named ${name}.` : `There is already a role named ${name}.`;
    if (!skill.trim()) return "Write the role's skill.";
    if (skill.length > SKILL_MAX) return `A skill has at most ${SKILL_MAX.toLocaleString("en-US")} characters.`;
    mkdirSync(join(this.root, "roles"), { recursive: true, mode: 0o700 });
    writeFileSync(join(this.root, "roles", `${name}.md`), `${skill.trim()}\n`, { mode: 0o600 });
    return "";
  }

  /**
   * Removes a role of yours, with its models and every feature's session of it, so a later role of
   * the same name starts new. The project's `.AI` files stay. Side effect: removes and writes files.
   * Test: test/team-roles.test.ts
   */
  removeRole(name: string): void {
    if (!this.customRoles().includes(name)) return;
    const models = this.defaultModels();
    delete models[name];
    if (this.setting("models")) this.setSetting("models", models);
    for (const project of this.projects()) {
      for (const session of project.sessions) {
        const file = join(this.root, project.id, session, "config.yaml");
        try {
          const config = this.read<{ roles?: Record<string, unknown>; sessions?: Record<string, unknown>; members?: unknown }>(file, {});
          if (!existsSync(file)) continue;
          delete config.roles?.[name];
          for (const key of Object.keys(config.sessions ?? {})) if (key === name || key.startsWith(`${name} `)) delete config.sessions![key];
          if (Array.isArray(config.members)) config.members = config.members.filter((member) => member !== name);
          this.write(file, config);
        } catch {
          // A damaged file of one feature does not keep the role.
        }
      }
    }
    rmSync(join(this.root, "roles", `${name}.md`), { force: true });
  }

  /** The plugins left out of the skill index. Test: test/team-accounts.test.ts */
  hiddenPlugins(): string[] {
    const saved = this.setting("hiddenPlugins");
    return (Array.isArray(saved) ? saved : []).filter((v) => typeof v === "string");
  }

  /** Side effect: writes settings.yaml. Test: test/team-accounts.test.ts */
  setPluginShown(key: string, shown: boolean): void {
    const others = this.hiddenPlugins().filter((k) => k !== key);
    this.setSetting("hiddenPlugins", shown ? others : [...others, key]);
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
    rmSync(this.sessionDir(project, session), { recursive: true, force: true });
  }

  /** The folder of an existing session; throws for any other name. Test: test/team-files.test.ts */
  sessionDir(project: string, session: string): string {
    const found = this.projects().find((p) => p.id === project);
    if (!found?.sessions.includes(session)) throw new Error("Unknown session");
    return join(this.root, project, session);
  }
}
