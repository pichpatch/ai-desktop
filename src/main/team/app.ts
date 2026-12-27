// Joins the team engine to this Mac: the real CLIs, git, the skills folder and the app folder.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { Catalog, type Get } from "./catalog";
import { subAgentSection } from "./sub-agents";
import { createFolder, defaultFolder, DOC_TEMPLATE, documentsFolder, projectDocs, readDocument } from "./docs";
import { findCli, type Verdict } from "../clis";
import { childEnv, findBinary, searchPath } from "../env";
import { launch } from "../process";
import type { Vault } from "../opencode-usage";
import { ask, isOpencode2 } from "../status";
import { Accounts } from "./accounts";
import { isPayAsYouGo, parseAgyModels, type RunSpec, type Update } from "./adapters";
import { CommandRunner } from "./command-run";
import { commandList, commandText, folderCommands, loadCommands, parseCommand, removeCommand, saveCommand, takeCommand } from "./commands";
import { TeamBridge } from "./bridge";
import { Availability, createLock, type Deps, Engine } from "./engine";
import { hub, programRunner } from "./github";
import { Meter } from "./meter";
import { allRoles, defaultModels, LEAD, nameAccounts, nameRoles, ROLES } from "./roles";
import { type Handle, runCli, stopAllRuns } from "./runner";
import { buildSkillIndex } from "./skill-index";
import { buildSkills, readRole } from "./skills";
import { PROJECT_CHAT, Store } from "./store";

const GIT_MAX = 20_000;

// Without the Mac's encryption no key is saved.
const NO_VAULT: Vault = {
  isEncryptionAvailable: () => false,
  encryptString: () => {
    throw new Error("No encryption");
  },
  decryptString: () => {
    throw new Error("No encryption");
  },
};

/** One git answer, "" on any failure. Side effect: runs git. Checked by: pnpm smoke:team. */
function git(directory: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile("git", ["-C", directory, ...args], { windowsHide: true, timeout: 20_000, maxBuffer: 4_000_000, encoding: "utf8" }, (error, stdout) => {
      if (error && !stdout) return resolve("");
      resolve(stdout.length > GIT_MAX ? `${stdout.slice(0, GIT_MAX)}\n(cut short; run git ${args[0]} to see all)` : stdout.trimEnd());
    });
  });
}

/** What git says about the project, for a model that takes over; "" without git. Test: test/team-app.test.ts */
export async function gitState(directory: string): Promise<string> {
  const branch = await git(directory, ["branch", "--show-current"]);
  const status = await git(directory, ["status", "--porcelain", "--untracked-files=all"]);
  // A project's own diff tools are not run.
  const diff = await git(directory, ["diff", "--no-ext-diff", "--no-textconv", "HEAD"]);
  const worktrees = await git(directory, ["worktree", "list"]);
  if (!worktrees) return "";
  return [`Branch: ${branch}`, `Worktrees:\n${worktrees}`, `git status:\n${status || "clean"}`, diff && `git diff:\n${diff}`]
    .filter(Boolean)
    .join("\n\n");
}

/** One GET from GitHub. No redirect is followed and nothing of yours is sent. Side effect: network. */
const download: Get = async (url) => {
  const response = await fetch(url, { redirect: "error", headers: { "User-Agent": "ai-desktop" }, signal: AbortSignal.timeout(30_000) });
  return { status: response.status, body: Buffer.from(await response.arrayBuffer()) };
};

export class TeamApp {
  private readonly store: Store;
  /** The skills of the official repositories. */
  readonly catalog: Catalog;
  private readonly availability = new Availability();
  private readonly lock = createLock();
  private readonly engines = new Map<string, Engine>();
  private readonly runners = new Map<string, CommandRunner>();
  private readonly hub = hub(programRunner(searchPath));
  private readonly verdicts = new Map<AgentCli, Verdict>();
  /** The socket the team tools reach; each run gets its own token. */
  private readonly bridge = new TeamBridge();
  private opened: { project: string; session: string } | undefined;
  private picked = "";
  private path = "";
  private skillsError = "";
  private readonly accounts: Accounts;
  private readonly meter: Meter;
  private agyList: string[] = [];
  /** Every role reads a feature's and the project's chat; a test of something else turns it off. */
  everyone = true;

  /** Side effect: creates the app folder. Checked by: pnpm smoke:team. */
  constructor(
    root: string,
    private readonly changed: () => void,
    private readonly notify: (text: string, open: () => void) => void = () => {},
    /** Where your own skills and plugins are read from; tests use another folder. */
    private readonly userHome = homedir(),
    vault: Vault = NO_VAULT,
    /** A role run ended, so the usage may have changed. */
    private readonly ran: () => void = () => {},
    /** A reply in progress grew. */
    live: () => void = () => {},
    /** Asks you for a folder; undefined when you cancel. Without it no role is asked for one. */
    private readonly chooseFolder?: (title: string, start: string) => Promise<string | undefined>,
    /** Reads the official skill repositories. */
    get: Get = download,
    /** Asks whether to make a role's documents folder; without it the folder dialog opens at once. */
    private readonly askCreate?: (message: string, folder: string) => Promise<"create" | "choose" | "cancel">,
  ) {
    this.store = new Store(root);
    this.catalog = new Catalog(join(root, "plug-in"), get);
    // A skill that moved has new paths, so the roles that have it start new.
    for (const id of this.catalog.migrate()) for (const role of this.catalog.rolesOf(id)) this.store.endSessions(role);
    this.meter = new Meter(this.store, live, changed);
    this.accounts = new Accounts(this.store, vault);
    nameAccounts((id) => this.accounts.name(id));
    nameRoles(() => this.store.customRoles());
    this.skillsError = this.buildRoles();
    // Until it listens, runs simply have no team tools.
    void this.bridge.listen().catch(() => {});
  }

  /** The installed OpenCode is version 2; known once `ready` was asked, which comes before every run. */
  private opencode2 = false;

  /** Where the built role files are. Checked by: pnpm smoke:team. */
  private get skillsDir(): string {
    return join(this.store.root, "skills");
  }

  /** Writes the role files again; returns why it cannot, or "". Side effect: writes skills/. Checked by: pnpm smoke:team. */
  private buildRoles(): string {
    try {
      const source = this.store.skillsFolder();
      // A built-in role is copied once; after that only Sync takes the skills folder's words.
      for (const role of ROLES) {
        if (this.store.role(role)) continue;
        const text = readRole(source, role);
        if (!text) throw new Error(`Press "Skills folder…" and choose one with a folder per role; no ${join(source, role, "SKILL.md")}`);
        this.store.writeRole(role, text);
      }
      buildSkills(source, this.skillsDir, this.store.roleTexts());
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    try {
      buildSkillIndex(this.userHome, this.skillsDir);
    } catch {
      // The index is a help only; roles work without it.
    }
    return "";
  }

  /**
   * Whether a model can run now. With an account only the account and the installed CLI count; else
   * the CLI's sign-in. Side effect: may run its status command. Test: test/team-app.test.ts
   */
  private async ready(cli: AgentCli, choice?: ModelChoice): Promise<{ ok: boolean; why: string }> {
    this.path = await searchPath();
    let binary = findBinary(cli, this.path);
    if (!binary) binary = findBinary(cli, (this.path = await searchPath(true)));
    if (!binary) return { ok: false, why: "not installed" };
    if (cli === "opencode") this.opencode2 = await isOpencode2(binary, this.path);
    if (choice?.account) {
      const why = this.accounts.problem(choice);
      return { ok: !why, why };
    }
    const verdict = await ask(findCli(cli), binary, this.path);
    this.verdicts.set(cli, verdict);
    return verdict.state === "logged-out" ? { ok: false, why: "signed out" } : { ok: true, why: "" };
  }

  /** Starts the real CLI for a role call. Side effect: uses quota, or an account's money. Test: test/team-app.test.ts */
  private run(spec: RunSpec, onUpdate: (update: Update) => void): Handle {
    const binary = findBinary(spec.choice.cli, this.path);
    if (!binary) return { result: Promise.resolve({ error: "not installed" }), stop: () => {} };
    // Subscription runs get no API-key variables; an account run gets its own one only.
    const env = childEnv(process.env, this.path);
    let key: string | undefined;
    if (spec.choice.account) {
      const opened = this.accounts.open(spec.choice);
      if ("why" in opened) return { result: Promise.resolve({ error: opened.why }), stop: () => {} };
      env[opened.variable] = key = opened.key;
    }
    const handle = runCli(binary, { ...spec, opencode2: this.opencode2 }, env, onUpdate, key);
    void handle.result.then(() => this.ran());
    return handle;
  }

  /** The models of your agy plan, read once and kept until the app quits. Side effect: runs `agy models`, which asks Google. Checked by: pnpm smoke:team. */
  async agyModels(): Promise<string[]> {
    if (this.agyList.length) return this.agyList;
    this.path = await searchPath();
    const binary = findBinary("agy", this.path);
    if (!binary) return [];
    const output = await new Promise<string>((resolve) => {
      const env = childEnv(process.env, this.path);
      const program = launch(binary, ["models"], env);
      const child = execFile(program.file, program.args, { cwd: this.userHome, env, windowsHide: true, timeout: 30_000, encoding: "utf8" }, (_error, stdout) => resolve(stdout));
      child.stdin?.end();
    });
    return (this.agyList = parseAgyModels(output));
  }

  /** What the Settings screen shows. Test: test/team-app.test.ts */
  settings(): SettingsView {
    const saved = this.store.defaultModels();
    return {
      accounts: this.accounts.list(),
      roles: allRoles(),
      roleTexts: this.store.roleTexts().map((role) => ({ ...role, builtIn: (ROLES as readonly string[]).includes(role.name) })),
      models: Object.fromEntries(allRoles().map((role) => [role, saved[role] ?? defaultModels(role)])),
      skillsFolder: this.store.skillsFolder(),
      subAgents: Object.fromEntries(allRoles().map((role) => [role, this.store.subAgents(role)])),
    };
  }

  /** Saves a role's sub-agents; returns why not, else "". Side effects: writes roles/, ends the role's sessions. Test: test/team-roles.test.ts */
  setSubAgents(role: unknown, list: unknown): string {
    const name = String(role);
    const busy = this.busy(name);
    if (busy) return busy;
    let why = "";
    this.changeSkills([name], () => (why = this.store.saveSubAgents(name, list)));
    return why;
  }

  /** Side effect: stores the encrypted key. Test: test/team-app.test.ts */
  addAccount(name: unknown, cli: unknown, key: unknown, provider: unknown): string {
    const why = this.accounts.add(name, cli, key, provider);
    if (!why) this.changed();
    return why;
  }

  /** Side effect: deletes the key. Test: test/team-app.test.ts */
  removeAccount(id: unknown): void {
    this.accounts.remove(id);
    this.changed();
  }

  /** Side effect: writes settings.yaml; features that exist are not touched. Test: test/team-app.test.ts */
  setDefaultModels(role: unknown, models: unknown): void {
    this.store.setDefaultModels(String(role), models);
    this.changed();
  }

  /** Why a role cannot be renamed or removed now, or "". */
  private busy(role: string): string {
    if ([...this.engines.values()].some((engine) => engine.holds(role))) return `${role} still has work. Stop it first.`;
    if ([...this.runners.values()].some((runner) => !["done", "stopped", undefined].includes(runner.view()?.status))) {
      return "A command is not finished. Stop or close it first.";
    }
    return "";
  }

  /**
   * Saves a new role (`editing` is "") or changes one, by its own skill and documents text; returns
   * why not, else "". Side effects: writes roles/ and the role files. Test: test/team-roles.test.ts
   */
  saveRole(name: unknown, skill: unknown, docs: unknown, editing: unknown): string {
    const old = String(editing ?? "");
    const renamed = !!old && old !== String(name);
    const busy = renamed ? this.busy(old) : "";
    if (busy) return busy;
    const why = this.store.saveRole(String(name), String(skill), String(docs ?? ""), old);
    if (why) return why;
    if (renamed) {
      for (const engine of this.engines.values()) engine.dropRole(old);
      this.catalog.moveRole(old, String(name));
    }
    this.skillsError = this.buildRoles();
    this.changed();
    return "";
  }

  /** What Sync would replace: the built-in roles and the commands whose text differs from the skills folder's. Test: test/team-roles.test.ts */
  syncChanges(): SyncChange[] {
    const source = this.store.skillsFolder();
    const commands = [...folderCommands(source)].flatMap(([name, after]): SyncChange[] => {
      const before = commandText(this.commandsDir, name);
      return before.trim() === after.trim() ? [] : [{ role: `/${name}`, parts: [{ part: "command", before, after }] }];
    });
    const roles = ROLES.flatMap((role): SyncChange[] => {
      const next = readRole(source, role);
      const now = this.store.role(role);
      if (!next) return [];
      const changed = (["skill", "docs"] as const).filter((part) => next[part].trim() !== (now?.[part] ?? "").trim());
      return changed.length ? [{ role, parts: changed.map((part) => ({ part, before: now?.[part] ?? "", after: next[part] })) }] : [];
    });
    return [...roles, ...commands];
  }

  /** Replaces the chosen built-in roles, and commands named `/name`, with the skills folder's. Side effect: writes roles/, commands/ and the role files. Test: test/team-roles.test.ts */
  sync(roles: unknown): void {
    const source = this.store.skillsFolder();
    for (const role of ROLES) {
      if (!Array.isArray(roles) || !roles.includes(role)) continue;
      const next = readRole(source, role);
      if (next) this.store.writeRole(role, next);
    }
    // A command is named as you type it, `/name`. One the app refuses is left as it was and named.
    const refused: string[] = [];
    for (const [name, text] of folderCommands(source)) {
      if (!Array.isArray(roles) || !roles.includes(`/${name}`)) continue;
      try {
        takeCommand(this.commandsDir, name, text);
      } catch (error) {
        refused.push(`/${name} was not taken: ${(error as Error).message}`);
      }
    }
    this.skillsError = this.buildRoles();
    this.changed();
    if (refused.length) throw new Error(refused.join(" "));
  }

  /** Saves a role's documents folder; returns why not, else "". Side effect: writes project.yaml. Test: test/team-roles.test.ts */
  setDocsFolder(project: string, role: string, chosen: string): string {
    const found = this.store.projects().find((p) => p.id === project);
    if (!found || !allRoles().includes(role)) return "Unknown project or role.";
    const result = documentsFolder(found.directory, chosen);
    if ("why" in result) return result.why;
    this.store.setDocsFolder(project, role, result.folder);
    this.changed();
    return "";
  }

  /** The Browse button: asks for the folder of a role in the open project; returns why not, else "". Checked by: pnpm smoke:team. */
  async browseDocs(role: unknown): Promise<string> {
    if (!this.opened || !this.chooseFolder) return "No session is open";
    const { project } = this.opened;
    const directory = this.store.projects().find((p) => p.id === project)!.directory;
    const now = this.store.docsFolders(project)[String(role)];
    const chosen = await this.chooseFolder(`Documents folder of ${role}`, now ? join(directory, now) : directory);
    return chosen ? this.setDocsFolder(project, String(role), chosen) : "";
  }

  /** Gets a role its documents folder before its first run; returns why it still cannot run, else "". */
  private async needDocuments(project: string, role: string): Promise<string> {
    if (this.store.docsFolders(project)[role]) return "";
    const found = this.store.projects().find((p) => p.id === project)!;
    const folder = defaultFolder(role, this.store.role(role)?.docs ?? "");
    const answer = this.askCreate
      ? await this.askCreate(`${role} needs a folder for its documents in ${found.name}.`, folder)
      : "choose";
    if (answer === "create") {
      const made = createFolder(found.directory, folder);
      if ("why" in made) return made.why;
      this.store.setDocsFolder(project, role, made.folder);
      this.changed();
      return "";
    }
    const chosen = answer === "choose" ? await this.chooseFolder!(`Choose the documents folder of ${role} in ${found.name}`, found.directory) : undefined;
    return chosen ? this.setDocsFolder(project, role, chosen) : "it has no documents folder. Press Retry to make or choose one.";
  }

  /** What a role is told about this project's document folders. */
  private documentsSection(project: string, role: string): string {
    const folders = this.store.docsFolders(project);
    const others = Object.entries(folders).filter(([name]) => name !== role && allRoles().includes(name));
    return [
      "## Documents in this project",
      folders[role] ? `Your documents folder: \`${folders[role]}/\`.` : "",
      others.length ? `Other roles' documents: ${others.map(([name, folder]) => `${name} \`${folder}/\``).join(", ")}.` : "",
      DOC_TEMPLATE,
    ]
      .filter(Boolean)
      .join("\n");
  }

  /** Removes a role of yours when nothing uses it; returns why not, else "". Side effect: removes files. Test: test/team-roles.test.ts */
  removeRole(name: unknown): string {
    const role = String(name);
    if (!this.store.customRoles().includes(role)) return `There is no role of yours named ${role}.`;
    const busy = this.busy(role);
    if (busy) return busy;
    for (const engine of this.engines.values()) engine.dropRole(role);
    this.store.removeRole(role);
    this.catalog.moveRole(role);
    this.skillsError = this.buildRoles();
    this.changed();
    return "";
  }

  /**
   * Changes a skill some roles have. A session already open would keep following what it was told,
   * so theirs end and the next call starts new; refused while one of them has work.
   */
  private changeSkills(roles: string[], change: () => void): void {
    const busy = roles.map((role) => this.busy(role)).find(Boolean);
    if (busy) throw new Error(busy);
    change();
    for (const role of roles) {
      for (const engine of this.engines.values()) engine.dropRole(role);
      this.store.endSessions(role);
    }
    this.changed();
  }

  /** Gives an installed skill to a role, or takes it back. Side effects: writes plug-in/ and ends the role's sessions. Test: test/team-catalog.test.ts */
  applySkill(id: unknown, role: unknown, ai: unknown, on: unknown): void {
    if (on === true && !allRoles().includes(String(role))) throw new Error("Unknown role");
    this.changeSkills([String(role)], () => this.catalog.apply(String(id), String(role), String(ai), on === true));
  }

  /**
   * The Skill index. A skill whose folder was deleted outside the app is first taken from its
   * roles, as Uninstall would; one with work keeps it until a later look. Side effects: network,
   * writes plug-in/, ends sessions. Test: test/team-catalog.test.ts
   */
  listSkills(refresh: boolean): Promise<CatalogView> {
    for (const id of this.catalog.orphans()) {
      const roles = this.catalog.rolesOf(id);
      if (!roles.some((role) => this.busy(role))) this.changeSkills(roles, () => this.catalog.unbind(id));
    }
    return this.catalog.list(refresh);
  }

  /** Saves your version of a skill, "" for the original. Side effects: writes plug-in/, ends the sessions of roles that have it. */
  editSkill(id: unknown, text: unknown): void {
    this.changeSkills(this.catalog.rolesOf(String(id)), () => this.catalog.edit(String(id), String(text ?? "")));
  }

  /** Saves a skill's replace list. Side effects: writes plug-in/, ends the sessions of roles that have it. */
  replaceInSkill(id: unknown, list: unknown): void {
    this.changeSkills(this.catalog.rolesOf(String(id)), () => this.catalog.replace(String(id), list));
  }

  /** Removes a skill from the app and from every role. Side effects: removes files, ends those roles' sessions. Test: test/team-catalog.test.ts */
  uninstallSkill(id: unknown): void {
    this.changeSkills(this.catalog.rolesOf(String(id)), () => this.catalog.uninstall(String(id)));
  }

  /** The session's engine, made on first use. Side effect: writes its config. Checked by: pnpm smoke:team. */
  private engine(project: string, session: string): Engine {
    const sessionDir = this.store.sessionDir(project, session);
    let engine = this.engines.get(sessionDir);
    if (engine) return engine;
    const found = this.store.projects().find((p) => p.id === project)!;
    const deps: Deps = {
      store: this.store,
      sessionDir,
      project: { ...found, channel: session === PROJECT_CHAT },
      skills: {
        dir: this.skillsDir,
        roleFile: (role, ai) => {
          this.skillsError = this.buildRoles();
          if (this.skillsError) throw new Error(this.skillsError);
          const file = this.store.readText(join(this.skillsDir, `${role}.md`)).trim();
          return [file, this.catalog.section(role, ai), this.documentsSection(project, role), subAgentSection(this.store.subAgents(role), ai)].filter(Boolean).join("\n\n");
        },
      },
      documentsNote: (role) => this.documentsSection(project, role),
      documentFolders: () => this.store.docsFolders(project),
      needDocuments: this.chooseFolder && ((role) => this.lock("documents dialog", () => this.needDocuments(project, role))),
      ready: (cli, choice) => this.ready(cli, choice),
      account: (choice) => (choice.account ? { name: this.accounts.name(choice.account), problem: this.accounts.problem(choice) } : undefined),
      api: (choice) => isPayAsYouGo(choice, this.verdicts.get(choice.cli)),
      run: (spec, onUpdate) => {
        // Each run of a role is given its sub-agents, a resumed one too.
        const agents = spec.choice.cli === "codex" ? this.store.codexSubAgents(spec.role) : this.store.subAgents(spec.role);
        const whole = { ...spec, agents };
        return this.meter.track(sessionDir, whole, onUpdate, (update) => this.run(whole, update));
      },
      gitState,
      everyone: this.everyone,
      availability: this.availability,
      lock: this.lock,
      changed: this.changed,
      bridge: this.bridge,
      // The app itself, run as node (ELECTRON_RUN_AS_NODE is set in the tool's environment).
      team: { command: process.execPath, script: join(__dirname, "mcp-server.js") },
      alert: (text) => this.notify(text, () => this.openSession(project, session)),
    };
    engine = new Engine(deps);
    this.engines.set(sessionDir, engine);
    const runner = new CommandRunner({
      engine,
      team: deps,
      hub: this.hub,
      commandsDir: this.commandsDir,
      notify: (text) => this.notify(text, () => this.openSession(project, session)),
      newId: () => randomUUID(),
    });
    this.runners.set(sessionDir, runner);
    return engine;
  }

  /** Where your own command files are. */
  private get commandsDir(): string {
    return join(this.store.root, "commands");
  }

  /** The open session's command runner. Checked by: pnpm smoke:team. */
  private runner(): CommandRunner {
    this.current();
    return this.runners.get(this.store.sessionDir(this.opened!.project, this.opened!.session))!;
  }

  /** The commands with their text, for the Commands screen. Side effect: reads files. Checked by: pnpm smoke:team. */
  commandFiles(): CommandFile[] {
    return commandList(this.commandsDir);
  }

  /** Saves a command file after the load checks. Side effect: writes it. Checked by: pnpm smoke:team. */
  saveCommand(text: unknown, opened: unknown): string {
    if (typeof text !== "string" || text.length > 20_000) return "The file is too long.";
    try {
      const { name } = parseCommand(text);
      // A changed name must not write over another command.
      if (name !== opened && commandList(this.commandsDir).some((c) => c.name === name)) return `There is already a command /${name}.`;
      saveCommand(this.commandsDir, name, text);
      this.changed();
      return "";
    } catch (error) {
      return (error as Error).message;
    }
  }

  /** Reset to default, or delete your own command. Side effect: deletes the file. Checked by: pnpm smoke:team. */
  removeCommand(name: unknown): string {
    if (typeof name !== "string") return "";
    try {
      removeCommand(this.commandsDir, name);
      this.changed();
      return "";
    } catch (error) {
      return (error as Error).message;
    }
  }

  /** A button of the step bar. Side effect: may start or stop runs. Checked by: pnpm smoke:team. */
  async command(action: unknown): Promise<void> {
    if (typeof action === "string") await this.runner().act(action);
  }

  /** The open session's engine. Checked by: pnpm smoke:team. */
  private current(): Engine {
    if (!this.opened) throw new Error("No session is open");
    return this.engine(this.opened.project, this.opened.session);
  }

  /** Reads the login states once, so `[api]` labels are right before a run. Side effect: runs status commands. Checked by: pnpm smoke:team. */
  async checkAccounts(): Promise<void> {
    await Promise.all((["claude", "codex", "opencode", "agy"] as const).map((cli) => this.ready(cli)));
    this.changed();
  }

  /** The replies in progress of the open feature. Checked by: pnpm smoke:team. */
  live(): LiveRun[] {
    return this.opened ? this.meter.running(this.store.sessionDir(this.opened.project, this.opened.session)) : [];
  }

  /** Everything the window shows. Checked by: pnpm smoke:team. */
  view(): TeamView {
    let open: TeamView["open"];
    let sessionError = "";
    try {
      if (this.opened) {
        const session = this.current().view();
        const used = this.meter.usage(this.store.sessionDir(this.opened.project, this.opened.session));
        const folders = this.store.docsFolders(this.opened.project);
        const roles = session.roles.map((role) => ({ ...role, tokens: used[role.name], docs: folders[role.name] }));
        open = { ...this.opened, ...session, roles, live: this.live(), command: this.runner().view(), links: this.links(this.opened.project, this.opened.session) };
      }
    } catch (error) {
      // A damaged session file must not take the project list with it.
      sessionError = error instanceof Error ? error.message : String(error);
    }
    const { skillsError } = this;
    const loaded = loadCommands(this.commandsDir);
    const commands: TeamView["commands"] = [...loaded.commands.values()].map(({ name, about }) => ({ name, about }));
    commands.push({ name: "discuss", about: `Each role in the chat gives a view, then ${LEAD} sums up` });
    for (const [name, refused] of loaded.refused) commands.push({ name, about: "", refused });
    const accounts = this.accounts.list();
    return { projects: this.store.projects(), skillsFolder: this.store.skillsFolder(), skillsError, sessionError, accounts, commands, open };
  }

  /** The folder chosen in the dialog; only this one can become a project. Checked by: pnpm smoke:team. */
  pickFolder(folder: string): string {
    this.picked = folder;
    return folder;
  }

  /** A project in the picked folder, with its first session. Side effect: writes files. Checked by: pnpm smoke:team. */
  createProject(name: unknown, brief: unknown): void {
    if (!this.picked) throw new Error("Choose the project folder first");
    const id = this.store.createProject(String(name).slice(0, 100), String(brief).slice(0, 4000), this.picked);
    this.picked = "";
    this.createSession(id);
  }

  /** A new session, opened. Side effect: writes files. Checked by: pnpm smoke:team. */
  createSession(project: unknown): void {
    const session = this.store.createSession(String(project));
    // The feature starts with the models you chose in Settings, and keeps them.
    const roles = this.store.defaultModels();
    if (Object.keys(roles).length) this.store.write(join(this.store.sessionDir(String(project), session), "config.yaml"), { roles });
    this.openSession(project, session);
  }

  /** Shows a session. Checked by: pnpm smoke:team. */
  openSession(project: unknown, session: unknown): void {
    // A feature opens on its session chat; a role's private conversation is behind its name.
    this.engine(String(project), String(session)).talk();
    this.opened = { project: String(project), session: String(session) };
    this.changed();
  }

  /** Names a feature. Side effect: writes feature.yaml. Test: test/team-app.test.ts */
  renameSession(project: unknown, session: unknown, name: unknown): void {
    if (session === PROJECT_CHAT) return;
    this.store.renameSession(String(project), String(session), String(name ?? ""));
    this.changed();
  }

  /**
   * Deletes a feature: the app's files for it, not the CLIs' transcripts, your repository or its
   * `.AI` files. Refused while it runs something. Side effect: removes its folder. Test: test/team-app.test.ts
   */
  deleteSession(project: unknown, session: unknown): void {
    const dir = this.store.sessionDir(String(project), String(session));
    const engine = this.engines.get(dir);
    const runner = this.runners.get(dir);
    if (engine?.view().running.length || runner?.view()?.status === "running") throw new Error("This feature is running something. Stop it first.");
    // Its timers end before its files go, so nothing writes into a folder that is gone.
    runner?.shutdown();
    engine?.shutdown();
    this.runners.delete(dir);
    this.engines.delete(dir);
    if (this.opened?.project === String(project) && this.opened.session === String(session)) this.opened = undefined;
    this.store.deleteSession(String(project), String(session));
    this.changed();
  }

  /**
   * A new feature with the models, chat members and conversation of another. The AI sessions are
   * not shared: each role starts a new one from its skill, its `.AI` files and the copied
   * conversation. Side effect: writes files. Test: test/team-app.test.ts
   */
  forkSession(project: unknown, session: unknown): void {
    if (session === PROJECT_CHAT) throw new Error("The project chat cannot be forked.");
    const from = this.store.sessionDir(String(project), String(session));
    const found = this.store.projects().find((p) => p.id === String(project))!;
    const { roles, members } = this.store.read<{ roles?: unknown; members?: unknown }>(join(from, "config.yaml"), {});
    const chat = this.store.read<unknown[]>(join(from, "conversation.yaml"), []);
    const fork = this.store.createSession(String(project));
    const to = this.store.sessionDir(String(project), fork);
    this.store.write(join(to, "config.yaml"), { ...(roles ? { roles } : {}), ...(members ? { members } : {}) });
    if (chat.length) this.store.write(join(to, "conversation.yaml"), chat);
    const name = found.titles[String(session)] || String(session).replace("session-", "Feature ");
    this.store.renameSession(String(project), fork, `${name} (fork)`);
    this.openSession(project, fork);
  }

  /**
   * Your message to the open session: a command when it starts with "/", an answer when a
   * command asks, else a message to the roles. Side effect: starts runs. Checked by: pnpm smoke:team.
   */
  async send(text: unknown, thread?: unknown): Promise<void> {
    if (typeof text !== "string") return;
    const message = text.slice(0, 20_000).trim();
    const decision = /^\/decide\s+(\d+)\s+([\s\S]+)$/.exec(message);
    if (decision) return this.current().decide(Number(decision[1]), decision[2].trim());
    const discussion = /^\/discuss(?:\s+([\s\S]*))?$/.exec(message);
    if (discussion) {
      const running = this.runner().view();
      if (running && running.status !== "done" && running.status !== "stopped") {
        return this.current().notice(`/${running.name} is not finished. Stop or close it, then /discuss.`);
      }
      return this.current().discuss(discussion[1] ?? "");
    }
    // Your own `/compact` is the CLI's command, not the app's: it goes to the role as typed.
    if (/^\/compact(\s|$)/.test(message)) {
      const engine = this.current();
      // Not waited for: the message box is free while the CLI works.
      return void engine.typedCompact(message).catch((error) => engine.notice(`${message} failed: ${error instanceof Error ? error.message : String(error)}`));
    }
    const command = /^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/.exec(message);
    if (command) this.current().endTalk();
    if (command) return this.runner().start(command[1], command[2]?.trim() ?? "");
    const under = Number.isInteger(thread) ? (thread as number) : undefined;
    // A reply in a thread is for the roles there, not for a command that asks.
    if (under !== undefined || !this.runner().message(message)) this.current().send(message, under);
  }

  /** Your reaction on a message of the open chat. Side effect: writes the chat. */
  react(entry: unknown, emoji: unknown): void {
    if (Number.isInteger(entry)) this.current().react(entry as number, String(emoji));
  }

  /** The open project's folder. */
  private openDirectory(): string {
    const found = this.store.projects().find((p) => p.id === this.opened?.project);
    if (!found) throw new Error("No session is open");
    return found.directory;
  }

  /** Every markdown document of the open project. Side effect: reads files. */
  docs(): DocFile[] {
    return projectDocs(this.openDirectory());
  }

  /** One of them. Side effect: reads the file. */
  readDoc(path: unknown): string {
    return readDocument(this.openDirectory(), String(path));
  }

  /** The threads of this feature's chat and the project's that roles replied in, for their private chats. */
  private links(project: string, session: string): ThreadLink[] {
    return [...new Set([session, PROJECT_CHAT])].flatMap((id) => {
      let chat: ChatEntry[];
      try {
        chat = this.store.read<ChatEntry[]>(join(this.store.sessionDir(project, id), "conversation.yaml"), []);
      } catch {
        return [];
      }
      const seen = new Set<string>();
      return chat.flatMap((entry) => {
        const root = entry.thread === undefined ? undefined : chat[entry.thread];
        if (!root || entry.kind !== "message" || entry.from === "you" || seen.has(`${entry.thread} ${entry.from}`)) return [];
        seen.add(`${entry.thread} ${entry.from}`);
        return [{ session: id, thread: entry.thread!, role: entry.from, at: entry.at, title: String(root.text).slice(0, 100) }];
      });
    });
  }

  /** A button of the status bar or the roles panel. Checked by: pnpm smoke:team. */
  act(action: unknown, role?: unknown): void | Promise<void> {
    const engine = this.current();
    if (action === "talk") return engine.talk(typeof role === "string" ? role : undefined);
    if (action === "compact-all") return engine.compactAll();
    if (action === "refresh-skill") {
      if (typeof role !== "string") throw new Error("Which role?");
      // Not waited for: the window shows the run.
      return void engine.refreshSkill(role).catch((error) => engine.notice(`${role} was not refreshed: ${error instanceof Error ? error.message : String(error)}`));
    }
    if (action === "compact" || action === "new") {
      if (typeof role !== "string") throw new Error("Which role?");
      if (action === "new") return engine.newSession(role);
      return void engine.compact(role).then(() => {});
    }
    if (action === "stop") engine.stop(typeof role === "string" ? role : undefined);
    else if (action === "switch") engine.switchModel();
    else if (action === "interrupt") engine.interrupt(typeof role === "string" ? role : undefined);
    else if (action === "retry") engine.retry();
    else if (action === "try-again") engine.tryAgain(typeof role === "string" ? role : undefined);
    else throw new Error("Unknown action");
  }

  /** Saves a role's model list. Side effect: writes config.yaml. Checked by: pnpm smoke:team. */
  setModels(role: unknown, models: unknown): Promise<void> {
    return this.current().changeModels(String(role), models);
  }

  /** Uses another skills folder. Side effect: writes settings and role files. Checked by: pnpm smoke:team. */
  setSkillsFolder(folder: string): void {
    this.store.setSkillsFolder(folder);
    this.skillsError = this.buildRoles();
    this.changed();
  }

  /** The Mac woke up: idle deadlines are worked out again from their timestamps. */
  powerResumed(): void {
    for (const engine of this.engines.values()) engine.powerResumed();
  }

  /** Ends every run, keeping each as interrupted. Side effect: kills the CLIs. Test: test/team-files.test.ts (stopAllRuns) */
  shutdown(): void {
    this.bridge.close();
    for (const runner of this.runners.values()) runner.shutdown();
    for (const engine of this.engines.values()) engine.shutdown();
    stopAllRuns();
  }
}
