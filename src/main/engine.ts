// Runs a message through the roles: @ routing, the limits on a chain, and moving to a role's
// next model when one is not available. The CLIs are passed in, so tests use fakes.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stringify } from "yaml";
import type { AgentEvent, Handle, Outcome, RunRequest } from "./agents";
import { cleanModels, isApi, modelKey, Unavailable, type CliCheck, type AgentCli, type ModelChoice } from "./models";
import { buildPrompt, chat, git, handoff } from "./prompt";
import { isRole, mayCall, ownerMentions, replyRequests, REVIEWERS, ROLES, type Role } from "./roles";
import { writeRoleFiles } from "./skills";
import type { Item, RunStatus, SessionStore, Store } from "./store";

export type { CliCheck };

export interface Deps {
  check(cli: AgentCli): Promise<CliCheck>;
  start(request: RunRequest, onEvent: (event: AgentEvent) => void): Promise<Handle>;
  now(): number;
  changed(project: string, session: string): void;
}

const MAX_LEVEL = 3;
const MAX_RUNS = 10;
const KEPT = 30;

interface Active {
  directory: string;
  role?: Role;
  model?: string;
  activity?: string;
  handle?: Handle;
  halt?: "stop" | "switch";
  finished: Promise<void>;
}

type Result = { reply: string; model: string; api: boolean } | "no-model" | "stopped";

export class Team {
  private away = new Unavailable();
  private checks: Partial<Record<AgentCli, CliCheck>> = {};
  private active = new Map<string, Active>();
  private closing = false;

  constructor(
    private store: Store,
    private deps: Deps,
  ) {}

  /** Whether any agent is running. Test: test/engine.test.ts */
  busy(): boolean {
    return this.active.size > 0;
  }

  /** What the window shows of a session. Side effect: none. Test: test/engine.test.ts */
  view(project: string, session: string): SessionView {
    const store = this.store.session(project, session);
    const config = store.config();
    const active = this.active.get(store.dir);
    // "running" with nothing running means the app quit during the run.
    const status = config.run.status === "running" && !active ? "interrupted" : config.run.status;
    const head = config.run.queue[0];
    const now = this.deps.now();
    const roles = ROLES.map((name): RoleView => {
      const models = config.roles[name].models.map((choice) => ({
        ...choice,
        api: isApi(choice, this.checks[choice.cli]),
        awayUntil: this.away.until(modelKey(choice), now),
      }));
      const unusable = models.every((m) => m.awayUntil);
      return { name, state: active?.role === name ? "working" : unusable ? "unavailable" : "free", models };
    });
    const role = active?.role ?? (status === "idle" ? undefined : head?.role);
    return { messages: store.messages(), roles, run: { status, role, model: active?.model, activity: active?.activity } };
  }

  /** Reads each CLI's login, for the [api] labels. Side effect: runs the status commands. Test: test/engine.test.ts */
  async refresh(): Promise<void> {
    await Promise.all(
      (["claude", "codex", "opencode"] as const).map(async (cli) => (this.checks[cli] = await this.deps.check(cli))),
    );
  }

  /** Replaces a role's models. Side effect: writes config.yaml. Test: test/engine.test.ts */
  setModels(project: string, session: string, role: unknown, models: unknown): void {
    if (!isRole(role)) throw new Error("Unknown role");
    const clean = cleanModels(models);
    this.store.session(project, session).update((config) => (config.roles[role].models = clean));
    this.deps.changed(project, session);
  }

  /**
   * Sends the owner's message to the roles it names, and runs until the chain ends or needs
   * the owner. Side effects: writes the session files and runs agents. Test: test/engine.test.ts
   */
  async send(project: string, session: string, text: string): Promise<void> {
    const store = this.ready(project, session);
    if (typeof text !== "string" || !text.trim() || text.length > 100_000) throw new Error("Nothing to send");
    const { roles, unknown } = ownerMentions(text);
    const old = store.config().run;
    if (old.queue.length) store.say({ from: "app", text: "The unfinished request was dropped." });
    store.say({ from: "owner", text });
    if (unknown) store.say({ from: "app", text: `There is no role named ${unknown}.` });
    const queue = roles.map((role): Item => ({ id: randomUUID(), role, from: "owner", text, level: 1 }));
    store.update((config) => (config.run = { status: "running", queue, runs: 0 }));
    await this.drive(project, session, store);
  }

  /**
   * The owner's answer when a chain waits: go on past the limit, try again, or drop it.
   * Side effects: as send. Test: test/engine.test.ts
   */
  async answer(project: string, session: string, answer: unknown): Promise<void> {
    if (answer === "stop") {
      const store = this.store.session(project, session);
      if (this.active.has(store.dir)) throw new Error("Stop the running role first");
      store.update((config) => (config.run = { status: "idle", queue: [], runs: 0 }));
      this.deps.changed(project, session);
      return;
    }
    if (answer !== "continue" && answer !== "retry") throw new Error("Unknown answer");
    const store = this.ready(project, session);
    const { run, roles } = store.config();
    const head = run.queue[0];
    if (!head) return;
    if (answer === "retry") this.away.clear(roles[head.role].models.map(modelKey));
    store.update((config) => {
      config.run.status = "running";
      if (answer === "continue") {
        config.run.runs = 0;
        for (const item of config.run.queue) item.level = Math.min(item.level, 1);
      }
    });
    await this.drive(project, session, store);
  }

  /** Stops the running role; its request is kept. Side effect: kills the CLI. Test: test/engine.test.ts */
  async stop(project: string, session: string): Promise<void> {
    await this.halt(this.store.session(project, session).dir, "stop");
  }

  /** Moves the running role to its next model. Side effect: kills the CLI. Test: test/engine.test.ts */
  async switchModel(project: string, session: string): Promise<void> {
    const active = this.active.get(this.store.session(project, session).dir);
    if (!active?.handle) return;
    active.halt = "switch";
    await active.handle.stop();
  }

  /** Stops every agent, for quitting. Side effect: kills the CLIs. Test: test/engine.test.ts */
  async stopAll(): Promise<void> {
    this.closing = true;
    await Promise.all([...this.active.keys()].map((dir) => this.halt(dir, "stop")));
    this.closing = false;
  }

  /** Asks one session's run to end and waits for it. */
  private async halt(dir: string, how: "stop"): Promise<void> {
    const active = this.active.get(dir);
    if (!active) return;
    active.halt = how;
    await active.handle?.stop();
    await active.finished;
  }

  /** The session's store, if a new run may start in it. */
  private ready(project: string, session: string): SessionStore {
    const store = this.store.session(project, session);
    if (this.closing) throw new Error("The app is quitting");
    if (this.active.has(store.dir)) throw new Error("A role is still working. Wait, or press Stop.");
    const { directory } = this.store.project(project);
    // Without git there are no worktrees, so only one agent may work in the folder.
    const shared = [...this.active.values()].some((other) => other.directory === directory);
    if (shared && !git(directory, "rev-parse", "--git-dir")) {
      throw new Error("Another session is working in this folder, and it has no git. Wait for it.");
    }
    return store;
  }

  /** Runs the queue, one role at a time. */
  private async drive(project: string, session: string, store: SessionStore): Promise<void> {
    let finish!: () => void;
    const active: Active = {
      directory: this.store.project(project).directory,
      finished: new Promise((resolve) => (finish = resolve)),
    };
    this.active.set(store.dir, active);
    let status: RunStatus = "idle";
    try {
      while (true) {
        this.deps.changed(project, session);
        const { run } = store.config();
        const item = run.queue[0];
        if (!item) break;
        if (item.level > MAX_LEVEL || run.runs >= MAX_RUNS) {
          const limit = `${MAX_RUNS} runs or ${MAX_LEVEL} levels`;
          store.say({ from: "app", text: `Stopped at the limit of ${limit} for one message. Continue?` });
          status = "limit";
          break;
        }
        const result = await this.runRole(project, session, store, active, item);
        if (result === "no-model") {
          status = "no-model";
          store.say({ from: "app", text: `No model is available for ${item.role}.` });
          break;
        }
        if (result === "stopped") {
          status = "interrupted";
          store.say({ from: "app", text: `${item.role} was stopped. Its changes to files stay.` });
          break;
        }
        this.settle(store, item, result);
      }
    } catch (error) {
      status = "interrupted";
      store.say({ from: "app", text: error instanceof Error ? error.message : String(error) });
    } finally {
      store.update((config) => {
        config.run.status = status;
        if (status === "idle") config.run.queue = [];
      });
      this.active.delete(store.dir);
      finish();
      this.deps.changed(project, session);
    }
  }

  /** Shows a reply, queues what it asks for, and hands answers to whoever waits for them. */
  private settle(store: SessionStore, item: Item, result: { reply: string; model: string; api: boolean }): void {
    const { reply, model, api } = result;
    const to = item.from === "owner" ? undefined : item.from;
    store.say({ from: item.role, to, text: reply, model, api });
    const wanted = replyRequests(reply);
    const calls = wanted.filter((r) => isRole(r.role) && r.text && mayCall(item.role, r.role));
    for (const refused of wanted.filter((r) => !calls.includes(r))) {
      const why = refused.role === "devops" ? "Only you can call devops." : `${item.role} cannot call ${refused.role}.`;
      store.say({ from: "app", text: why });
    }
    const report: Item = { ...item, id: randomUUID(), asked: item.asked ?? item.id, answers: [], handoff: false, text: "" };
    const next = calls.map((call): Item => {
      const id = randomUUID();
      store.asked(item.role, call.role as Role, id, call.text);
      return { id, role: call.role as Role, from: item.role, text: call.text, level: item.level + 1, parent: report.id };
    });
    store.update((config) => {
      config.run.queue.shift();
      if (next.length) config.run.queue.unshift(...next, report);
      else config.run.queue.find((other) => other.id === item.parent)?.answers?.push({ role: item.role, text: reply });
    });
    if (!next.length && item.from !== "owner") {
      store.answered(item.from, item.role, item.asked ?? item.id, reply);
    }
  }

  /** Runs one queued request on the first of the role's models that can take it. */
  private async runRole(
    project: string,
    session: string,
    store: SessionStore,
    active: Active,
    item: Item,
  ): Promise<Result> {
    const role = item.role;
    active.role = role;
    store.update((config) => config.run.runs++);
    for (const choice of store.config().roles[role].models) {
      if (active.halt === "stop") return "stopped";
      const key = modelKey(choice);
      if (this.away.until(key, this.deps.now())) continue;
      const check = (this.checks[choice.cli] = await this.deps.check(choice.cli));
      if (check.state === "not-installed" || check.state === "logged-out") {
        this.lose(store, role, key, check.state === "logged-out" ? "signed out" : "not installed");
        continue;
      }
      const last = store.config().last[role];
      if (last && last !== key) store.say({ from: "app", text: `${role} continues on ${key}.` });
      store.update((config) => (config.last[role] = key));
      active.model = key;
      // A second try covers a lost session or a CLI that crashed once.
      for (let attempt = 1; attempt <= 2; attempt++) {
        const outcome = await this.attempt(project, session, store, active, item, choice);
        if (outcome.reply !== undefined) return { reply: outcome.reply, model: key, api: isApi(choice, check) };
        // The next try, whoever makes it, starts anew and is told what was done.
        item.handoff = true;
        store.update((config) => {
          delete config.sessions[role];
          const queued = config.run.queue.find((other) => other.id === item.id);
          if (queued) queued.handoff = true;
        });
        if (active.halt === "switch") {
          active.halt = undefined;
          this.lose(store, role, key, "you switched");
          break;
        }
        if (outcome.stopped || active.halt === "stop") return "stopped";
        if (outcome.limit) {
          const resetsAt = outcome.limit.resetsAt ? outcome.limit.resetsAt * 1000 : undefined;
          this.lose(store, role, key, "limit reached", resetsAt);
          break;
        }
        if (attempt === 2) this.lose(store, role, key, `failed twice: ${(outcome.error ?? "no reply").slice(0, 200)}`);
      }
    }
    return "no-model";
  }

  /** Marks a model away and says so in the chat. */
  private lose(store: SessionStore, role: Role, key: string, why: string, until?: number): void {
    this.away.mark(key, this.deps.now(), until);
    store.say({ from: "app", text: `${role}: ${key} is not available (${why}).` });
    // So that the next model that runs is announced.
    store.update((config) => (config.last[role] = config.last[role] ?? key));
  }

  /** One run of one CLI, recording its progress as it goes. */
  private async attempt(
    project: string,
    session: string,
    store: SessionStore,
    active: Active,
    item: Item,
    choice: ModelChoice,
  ): Promise<Outcome> {
    const { name, directory, brief } = this.store.project(project);
    const role = item.role;
    const reviewer = REVIEWERS.includes(role);
    const config = store.config();
    const key = modelKey(choice);
    const saved = config.sessions[role];
    const resume = !reviewer && !item.handoff && saved?.key === key ? saved : undefined;
    const request = item.answers
      ? `Answers to what you asked:\n\n${item.answers.map((a) => `## ${a.role}\n\n${a.text}`).join("\n\n")}`
      : item.text;

    const earlier = store.record(role);
    const progress = item.handoff && earlier.id === item.id ? earlier.progress : { commands: [], files: [] };
    const record = {
      id: item.id,
      from: item.from,
      request,
      model: key,
      step: "working",
      branch: git(directory, "rev-parse", "--abbrev-ref", "HEAD"),
      directory,
      progress,
    };

    // A resumed session already knows its own replies; a new one is told everything.
    let messages = store.messages().slice(resume?.seen ?? 0);
    if (resume) messages = messages.filter((m) => m.from !== role);
    // Answers to this role arrive as its request.
    if (item.answers) messages = messages.filter((m) => m.to !== role);
    // The owner's message being answered is the request itself, so it is not repeated.
    const asking = messages.findLastIndex((m) => m.from === "owner" && m.text === item.text);
    const history = reviewer ? "" : chat(messages.filter((_, index) => index !== asking));
    if (!resume) writeRoleFiles(this.store.skillsFolder(), this.store.skillsOut());
    const prompt = buildPrompt({
      role,
      start: resume
        ? undefined
        : {
            roleFile: readFileSync(join(this.store.skillsOut(), `${role}.md`), "utf8"),
            name,
            directory,
            brief,
            files: reviewer ? undefined : store.dir,
            record: reviewer || !earlier.response ? undefined : stringify({ request: earlier.request, response: earlier.response }),
          },
      history,
      handoff: item.handoff && !reviewer ? handoff(directory, record) : undefined,
      from: item.from,
      request,
    });

    store.setRecord(role, record);
    this.deps.changed(project, session);
    const seen = (event: AgentEvent) => {
      if (event.kind === "message") record.progress.lastMessage = event.text.slice(0, 2000);
      else {
        const list = event.kind === "command" ? record.progress.commands : record.progress.files;
        const entry = (event.kind === "command" ? event.text : event.path).slice(0, 500);
        if (!list.includes(entry)) list.push(entry);
        list.splice(0, list.length - KEPT);
        active.activity = entry;
      }
      store.setRecord(role, record);
      this.deps.changed(project, session);
    };
    const handle = await this.deps.start(
      {
        cli: choice.cli,
        model: choice.model,
        effort: choice.effort,
        prompt,
        session: resume?.id,
        cwd: directory,
        addDir: reviewer ? undefined : store.dir,
        role,
      },
      seen,
    );
    active.handle = handle;
    // Stop may have been pressed while the CLI was starting.
    if (active.halt) void handle.stop();
    const outcome = await handle.done;
    active.handle = undefined;
    active.activity = undefined;

    if (outcome.reply === undefined) {
      store.setRecord(role, { ...record, step: "cut off" });
      return outcome;
    }
    store.setRecord(role, { ...record, step: "done", response: outcome.reply });
    if (outcome.session && !reviewer) {
      // Everything up to now, and the reply about to be added, is known to this session.
      const seenCount = store.messages().length + 1;
      store.update((c) => (c.sessions[role] = { key, id: outcome.session!, seen: seenCount }));
    }
    return outcome;
  }
}
