// What the app keeps in ~/.ai-desktop (plan §5): settings, role files, projects and sessions.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { privateDir, readYaml, writeYaml } from "./files";
import type { ModelChoice } from "./models";
import { defaultModels, ROLES, type Role } from "./roles";

export interface Item {
  id: string;
  role: Role;
  /** "owner" or the role that asked. */
  from: string;
  text: string;
  level: number;
  /** The report item that waits for this answer. */
  parent?: string;
  /** On a report item: the id the caller's @ was logged under. */
  asked?: string;
  /** Set on the item that gives a caller the answers it asked for. */
  answers?: { role: Role; text: string }[];
  /** An earlier try was cut off, so the next model gets what it had done. */
  handoff?: boolean;
}

export type RunStatus = "idle" | "running" | "limit" | "no-model" | "interrupted";

export interface Config {
  roles: Record<Role, { models: ModelChoice[] }>;
  /** Each role's saved CLI session: for which model, and how much of the chat it has seen. */
  sessions: Partial<Record<Role, { key: string; id: string; seen: number }>>;
  /** The model each role last ran on, to say when it changes. */
  last: Partial<Record<Role, string>>;
  run: { status: RunStatus; queue: Item[]; runs: number };
}

export interface Message {
  /** "owner", "app" or a role. */
  from: string;
  to?: string;
  text: string;
  model?: string;
  api?: boolean;
  at: string;
}

export interface Project {
  id: string;
  name: string;
  directory: string;
  brief: string;
  sessions: { id: string; name: string }[];
}

const ID = /^[a-z0-9][a-z0-9-]*$/;
// "skills" holds the built role files.
const RESERVED = new Set(["skills"]);

/** A folder name made from a title, not yet taken. Test: test/store.test.ts */
function freeName(title: string, fallback: string, taken: (name: string) => boolean): string {
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || fallback;
  let name = base;
  for (let n = 2; taken(name); n++) name = `${base}-${n}`;
  return name;
}

/** One session's folder. Every call reads or writes the files, so a restart loses nothing. */
export class SessionStore {
  constructor(readonly dir: string) {}

  /** The session's roles, models, CLI sessions and run state. Test: test/store.test.ts */
  config(): Config {
    return readYaml(join(this.dir, "config.yaml"), undefined as unknown as Config);
  }

  /** Changes the config in one step. Side effect: writes config.yaml. Test: test/store.test.ts */
  update(change: (config: Config) => void): Config {
    const config = this.config();
    change(config);
    writeYaml(join(this.dir, "config.yaml"), config);
    return config;
  }

  /** The main chat. Test: test/engine.test.ts */
  messages(): Message[] {
    return readYaml<Message[]>(join(this.dir, "conversation.yaml"), []);
  }

  /** Adds a chat message and returns the new count. Side effect: writes conversation.yaml. Test: test/engine.test.ts */
  say(message: Omit<Message, "at">): number {
    const messages = [...this.messages(), { ...message, at: new Date().toISOString() }];
    writeYaml(join(this.dir, "conversation.yaml"), messages);
    return messages.length;
  }

  /** A role's own record: request, progress and response. Test: test/engine.test.ts */
  record(role: Role): Record<string, any> {
    return readYaml<Record<string, any>>(join(this.dir, `${role}.yaml`), {});
  }

  /** Replaces a role's record. Side effect: writes {role}.yaml. Test: test/engine.test.ts */
  setRecord(role: Role, record: Record<string, unknown>): void {
    writeYaml(join(this.dir, `${role}.yaml`), record);
  }

  /** Logs an @ between two roles. Side effect: writes {from}-to-{to}.yaml. Test: test/engine.test.ts */
  asked(from: string, to: Role, id: string, request: string): void {
    const file = join(this.dir, `${from}-to-${to}.yaml`);
    writeYaml(file, [...readYaml<object[]>(file, []), { id, at: new Date().toISOString(), request }]);
  }

  /** Adds the answer to a logged @. Side effect: writes {from}-to-{to}.yaml. Test: test/engine.test.ts */
  answered(from: string, to: Role, id: string, answer: string): void {
    const file = join(this.dir, `${from}-to-${to}.yaml`);
    const entries = readYaml<{ id: string }[]>(file, []);
    writeYaml(file, entries.map((entry) => (entry.id === id ? { ...entry, answer } : entry)));
  }
}

export class Store {
  constructor(readonly root: string) {}

  /** The folder the built role files go to. Test: test/engine.test.ts */
  skillsOut(): string {
    return join(this.root, "skills");
  }

  /** The dev-team skills folder to build role files from. Test: test/store.test.ts */
  skillsFolder(): string {
    const settings = readYaml<{ skillsFolder?: string }>(join(this.root, "settings.yaml"), {});
    return settings.skillsFolder ?? join(homedir(), "Documents/code/dev-team/skills");
  }

  /** Saves the skills folder. Side effect: writes settings.yaml. Test: test/engine.test.ts */
  setSkillsFolder(folder: string): void {
    privateDir(this.root);
    const file = join(this.root, "settings.yaml");
    writeYaml(file, { ...readYaml<object>(file, {}), skillsFolder: folder });
  }

  /** All projects with their sessions. Test: test/store.test.ts */
  projects(): Project[] {
    if (!existsSync(this.root)) return [];
    return readdirSync(this.root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(this.root, entry.name, "project.yaml")))
      .map((entry) => {
        const dir = join(this.root, entry.name);
        const project = readYaml(join(dir, "project.yaml"), { name: entry.name, directory: "", brief: "" });
        const sessions = readdirSync(dir, { withFileTypes: true })
          .filter((s) => s.isDirectory() && existsSync(join(dir, s.name, "config.yaml")))
          .map((s) => ({ id: s.name, name: s.name }))
          .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
        return { id: entry.name, ...project, sessions };
      });
  }

  /** The project with this id; throws for one the app did not make. Test: test/store.test.ts */
  project(id: unknown): Project {
    const project = this.projects().find((p) => p.id === id);
    if (!project) throw new Error("Unknown project");
    return project;
  }

  /** The session's store; throws unless both ids name existing folders. Test: test/store.test.ts */
  session(project: unknown, session: unknown): SessionStore {
    const ids = [project, session];
    if (!ids.every((id) => typeof id === "string" && ID.test(id))) throw new Error("Unknown session");
    const dir = join(this.root, project as string, session as string);
    if (!existsSync(join(dir, "config.yaml"))) throw new Error("Unknown session");
    return new SessionStore(dir);
  }

  /** Makes a project with its first session. Side effect: creates folders and files. Test: test/store.test.ts */
  createProject(name: string, directory: string, brief: string): string {
    privateDir(this.root);
    const id = freeName(name, "project", (n) => RESERVED.has(n) || existsSync(join(this.root, n)));
    writeYaml(join(this.root, id, "project.yaml"), { name: name.trim() || id, directory, brief });
    this.createSession(id);
    return id;
  }

  /** Adds a session with all roles and their default models. Side effect: writes config.yaml. Test: test/engine.test.ts */
  createSession(project: string): string {
    const dir = join(this.root, project);
    if (!ID.test(project) || !existsSync(join(dir, "project.yaml"))) throw new Error("Unknown project");
    let n = 1;
    while (existsSync(join(dir, `session-${n}`))) n++;
    const id = `session-${n}`;
    const roles = Object.fromEntries(ROLES.map((role) => [role, { models: defaultModels(role) }])) as Config["roles"];
    const config: Config = { roles, sessions: {}, last: {}, run: { status: "idle", queue: [], runs: 0 } };
    writeYaml(join(dir, id, "config.yaml"), config);
    return id;
  }
}
