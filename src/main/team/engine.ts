// One session's role calls: who runs next, the `@` chain and its limits, and user-selected models.
// Everything it must remember is in the session's files.
import { appendFileSync, mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { docProblems, templateProblems } from "./docs";
import type { RunSpec, Update } from "./adapters";
import type { TeamBridge } from "./bridge";
import { Compactor, type Reading } from "./compaction";
import { type Clock, realClock } from "./idle";
import type { LookBack } from "./look-back";
import { agentRequests, audience, ownerTargets, visibleTo } from "./mentions";
import { buildPrompt, type Progress, TEAM_LINES } from "./prompt";
import { EMOJI, passes } from "./reactions";
import { allRoles, choiceKey, choiceLabel, contextWindow, defaultModels, isRole, LEAD, MAX_MODELS, mayCall, modelList, validChoice, ROLES } from "./roles";
import type { Handle, RunResult } from "./runner";
import type { Store } from "./store";
import { type Topic, type TopicHost, Topics } from "./topics";
import { contextDir, linkedContext, readContext, savePrompt } from "./context";
import { type SessionRecord, Turns } from "./turns";

const MAX_LEVELS = 3;
/** How many times one call may ask again after its answers; the levels alone do not stop that. */
const MAX_ROUNDS = 5;
/** All the replies one of your messages may lead to; past it the rest is dropped, without asking you. */
const MAX_RUNS = 50;
const RETRY_AFTER_MS = 15 * 60_000;
const REPORT =
  "The roles you asked have answered; their replies are above. Continue your task. " +
  "Report to the owner, or ask again only if work is still missing.";

/** Models that are not used for a while. Shared by all sessions; forgotten when the app quits. */
export class Availability {
  private marks = new Map<string, { until: number; why: string }>();

  constructor(readonly now: () => number = Date.now) {}

  /** The mark on a model that still holds. Test: test/team-engine.test.ts */
  get(key: string): { until: number; why: string } | undefined {
    const mark = this.marks.get(key);
    if (mark && mark.until <= this.now()) this.marks.delete(key);
    return this.marks.get(key);
  }

  /** Test: test/team-engine.test.ts */
  mark(key: string, until: number, why: string): void {
    this.marks.set(key, { until, why });
  }

  /** Test: test/team-engine.test.ts */
  clear(keys: string[]): void {
    keys.forEach((key) => this.marks.delete(key));
  }
}

export type Lock = <T>(key: string, run: () => Promise<T>, share?: string) => Promise<T>;

/**
 * Who may use a project folder together. Runs that name different shares (roles) go side by side;
 * the same share goes in turn; a run with no share has the folder to itself. All in the order
 * asked. Test: test/team-engine.test.ts
 */
export function createLock(): Lock {
  const tails = new Map<string, { alone: Promise<unknown>; shared: Map<string, Promise<unknown>> }>();
  return (key, run, share) => {
    const tail = tails.get(key) ?? { alone: Promise.resolve(), shared: new Map<string, Promise<unknown>>() };
    tails.set(key, tail);
    const before = share === undefined ? [tail.alone, ...tail.shared.values()] : [tail.alone, tail.shared.get(share)];
    const next = Promise.all(before).then(run);
    const done = next.catch(() => {});
    if (share === undefined) {
      tail.alone = done;
      tail.shared.clear();
    } else tail.shared.set(share, done);
    return next;
  };
}

export interface Deps {
  store: Store;
  sessionDir: string;
  /** `channel` marks the project's own chat, which is not a feature's. */
  project: { name: string; brief: string; directory: string; channel?: boolean };
  /** `ai` is the CLI the role is about to run on, for the skills you gave it on that one. */
  skills: { dir: string; roleFile(role: string, ai?: string): string };
  /** What a role is told about the project's documents folders; a resumed session is told again. */
  documentsNote?(role: string): string;
  /** The roles' documents folders in this project. */
  documentFolders?(): Record<string, string>;
  /** Asks for a role's documents folder when it has none; why it still cannot run, else "". */
  needDocuments?(role: string): Promise<string>;
  /** Whether a model can run: its CLI is installed, and signed in or given a usable account. */
  ready(cli: AgentCli, choice: ModelChoice): Promise<{ ok: boolean; why: string }>;
  /** The name of a model's account, and why it cannot be used. */
  account?(choice: ModelChoice): { name: string; problem: string } | undefined;
  api(choice: ModelChoice): boolean;
  run(spec: RunSpec, onUpdate: (update: Update) => void): Handle;
  gitState(directory: string): Promise<string>;
  availability: Availability;
  lock: Lock;
  changed(): void;
  /** Every role is sent a message of the open chat, to answer or react to; else only those it is for. */
  everyone?: boolean;
  /** The team tools: the socket the CLIs reach, and the program that serves them. Without it roles cannot ask by tool. */
  bridge?: TeamBridge;
  team?: { command: string; script: string };
  /** Finds what was said earlier in the project's chats. */
  lookBack?: LookBack;
  clock?: Clock;
  /** A line for you outside the chat (a notification when the app is not in front). */
  alert?(text: string): void;
}

/** What compaction keeps when the compaction skill does not say. */
export const DEFAULT_COMPACT =
  "Leave out your reasoning, options you tried, tool output, and code that is already in the repository.";

interface Job {
  id: number;
  /** The owner's message it comes from. */
  msg: number;
  role: string;
  from: string;
  request: string;
  level: number;
  question?: boolean;
  report?: boolean;
  /** On a report call: how many times this call has been answered. */
  round?: number;
  /** On a report call: the request another role made that this role is still answering. */
  asked?: { from: string; request: string; id: number };
  handoff?: boolean;
  blocked?: Waiting["kind"];
  why?: string;
  /** Part of what a command asked for, so the command decides when it may start. */
  command?: boolean;
  once?: boolean;
  /** Where it works when not the project folder: a command's branch checkout in the session. */
  cwd?: string;
  /** Part of a team discussion: one view, no tools, and nothing it asks for runs. */
  discussion?: boolean;
  /** The record of the run you interrupted for this message. */
  cut?: Progress;
  /** In a chat every role reads: the thread the reply goes in. */
  thread?: number;
  /** The chat entry this call is about, which its reaction goes on. */
  about?: number;
  /** In a role's private chat. */
  dm?: string;
  /** The role was not named: it may answer, or react and stay out. */
  look?: boolean;
}

/** The line a reply that asks you something ends with. */
const WAITING = /^Result:\s*waiting for user/im;

/** What a running command is told about the calls it asked for. */
export interface Hooks {
  /** Whether a call of this request may start now. */
  mayRun(msg: number): boolean;
  /** A run ended, with the tokens it reported. */
  ran(msg: number, run: { role: string; choice: ModelChoice; sessionId?: string; tokens: Tokens }): void;
  /** A call waits for the owner. */
  blocked(msg: number, kind: Waiting["kind"]): void;
}

/** Tokens a run reported; `total` when the count is the whole session's so far. */
export interface Tokens {
  count?: number;
  total?: boolean;
}

/** Every reason a call can wait; anything else in a saved queue is dropped. */
const BLOCKED: Waiting["kind"][] = ["no-model", "interrupted", "problem"];

interface Queue {
  next: number;
  jobs: Job[];
  /** Replies so far, by the message they come from. */
  counts: Record<string, number>;
  /** The calls with a run going. */
  running: number[];
}

/** A call being worked on. */
interface Active {
  job: Job;
  choice?: ModelChoice;
  handle?: Handle;
  stop?: boolean;
  cutBy?: Job;
}

interface Config {
  roles: Record<string, ModelChoice[]>;
  /** One current session per role, shared with workflow turns; OpenCode also has one per checkout. */
  sessions: Record<string, SessionRecord>;
  /** Who is in the chat besides the lead role. */
  members: string[];
}

/** Which one role owns a chat message that names nobody. Test: test/team-channels.test.ts */
function ownership(role: string, reply: boolean): string {
  return [
    "Exactly one role owns a message that names nobody. The first line that fits decides:",
    ...(reply ? ["- a follow-up to an answer in this thread: the role that gave that answer;"] : []),
    "- login, permissions, secrets, a dependency or an attack: `cybersecurity`;",
    "- a problem the owner saw on a screen: `qa`, which reproduces it first and then asks `dev` for the cause;",
    "- any other bug, error, wrong data or slowness, or one where it is not clear where it showed: `dev`;",
    "- testing or reviewing a change, whether it is ready, a release check, a draft release or a full test: `qa`;",
    "- a new idea, a screen, a user flow, wording or a business rule: `design`;",
    "- code, data or setup: `dev`;",
    `- anything else, or more than one of these: \`${LEAD}\`, which asks the others.`,
    ...((ROLES as readonly string[]).includes(role) ? [] : ["Your role is not in this list: answer only when the message is about your own subject by name."]),
    "If the owner is another role, the message is not your task.",
  ].join("\n");
}

/** `seen` is how much of the chat the run was given. */
type Outcome =
  | { reply: string; choice: ModelChoice; sessionId?: string; seen: number; total?: number; refused?: string[]; usage?: TokenUse; reaction?: string; prior?: Progress; untracked?: boolean }
  | "no-model"
  | "stopped"
  | "interrupted"
  | "quit";

export class Engine {
  private queue: Queue;
  /** By role: a role has one call at a time, and different roles work side by side. */
  private readonly active = new Map<string, Active>();
  /** Ends the wait of `drain` so it looks at the queue again. */
  private nudge: (() => void) | undefined;
  private pumping: Promise<void> | undefined;
  /** Woken while working, so the queue is looked at once more at the end. */
  private again = false;
  private closed = false;
  private waiters = new Map<number, (reply: string | undefined) => void>();

  audit(event: string, role: string, choice?: ModelChoice, session?: string, state?: string): void {
    const entry = { at: new Date().toISOString(), event, role, cli: choice?.cli, model: choice?.model, effort: choice?.effort, session, state };
    appendFileSync(this.file("lifecycle.jsonl"), JSON.stringify(entry) + "\n", { mode: 0o600 });
  }

  private replies = new Map<number, string>();
  hooks: Hooks | undefined;
  readonly compactor: Compactor;
  private readonly turns: Turns;
  private readonly topics: Topics;
  private sweeper: ReturnType<typeof setInterval> | undefined;
  private lastTopicStatus = new Map<number, string>();

  /** Side effects: writes the session's first config; marks a run cut off by a quit. Test: test/team-engine.test.ts */
  constructor(private readonly deps: Deps) {
    const clock = deps.clock ?? realClock;
    this.turns = new Turns({
      project: deps.project,
      sessionDir: deps.sessionDir,
      skillsDir: deps.skills.dir,
      roleFile: (role, ai) => deps.skills.roleFile(role, ai),
      choice: (role) => (isRole(role) ? this.current(role) : undefined),
      session: (role) => this.config().sessions[role],
      setSession: (role, record) => this.setSession(role, record),
      chat: (role) => this.chat().filter((e) => visibleTo(e, role)),
      seen: () => this.chat().length,
      ready: (cli, choice) => deps.ready(cli, choice),
      notice: (text) => this.notice(text),
      unavailable: (choice) => deps.availability.get(choiceKey(choice)),
      markUnavailable: (choice, why, resetsAt) => {
        const now = deps.availability.now();
        deps.availability.mark(choiceKey(choice), resetsAt ? Math.max(resetsAt * 1000, now + 60_000) : now + RETRY_AFTER_MS, why);
      },
      run: (spec, onUpdate) => {
        this.audit(spec.sessionId ? "continue" : "start", spec.role, spec.choice, spec.sessionId);
        const handle = deps.run(spec, onUpdate);
        void handle.result.then(result => this.audit(result.error || result.stopped ? "failed" : "report", spec.role, spec.choice, result.sessionId));
        return handle;
      },
      lock: (role, run) => deps.lock(deps.project.directory, run, role),
      topics: () => this.topics,
      bridge: deps.bridge,
      team: deps.team,
      lookBack: deps.lookBack,
      compactInstruction: () => this.compactInstruction(),
    });
    this.turns.onForkOpen = (role) => this.compactor.forkOpened(role);
    this.turns.onForkClose = (role) => this.compactor.forkClosed(role);
    const host: TopicHost = {
      fork: (topic, message) => this.turns.fork(topic, message),
      main: (role, message, topic) => this.mainTurn(role, message, topic),
      endFork: (topic) => this.turns.endFork(topic),
      alert: (text) => this.alert(text),
      report: (role, text, other) => {
        if (isRole(role)) this.say(role, text, this.current(role), undefined, [other]);
      },
      now: () => clock.now(),
      save: (all, topic) => this.saveTopics(all, topic),
    };
    this.topics = new Topics(host, this.loadTopics());
    this.compactor = new Compactor(
      {
        clock,
        perform: async (role) => {
          const before = this.config().sessions[role]?.id;
          const result = await this.turns.compact(role);
          this.audit(result.ok ? "compact" : "failed", role, this.current(role), this.config().sessions[role]?.id, before);
          return result;
        },
        alert: (text) => this.alert(text),
        changed: () => deps.changed(),
        save: (activity) => deps.store.write(this.file("sessions.yaml"), { activity }),
      },
      {},
    );
    const saved = deps.store.read<{ activity?: ReturnType<Compactor["snapshot"]> }>(this.file("sessions.yaml"), {});
    for (const [role, a] of Object.entries(saved.activity ?? {})) {
      if (!isRole(role) || !Number.isFinite(a?.at)) continue;
      // The window is worked out again, so a wrong one saved earlier does not stay. Codex counts
      // saved earlier were totals of a turn, not the size of the context.
      const choice = this.current(role);
      this.compactor.restore(role, a.at, !!a.stopped, choice.cli === "codex" ? undefined : a.tokens, this.windowOf(choice), !!a.failed);
    }
    if (deps.bridge) this.sweeper = setInterval(() => this.topics.sweep(), 60_000).unref();
    this.queue = this.loadQueue();
    // Nothing starts by itself after a restart: a cut-off call waits for Retry. Only the calls
    // that were running have unfinished work, and their cut sessions are not resumed.
    const cuts = this.queue.jobs.filter((j) => this.queue.running.includes(j.id));
    const question = this.queue.jobs.find(j => j.question);
    const waiting = this.queue.jobs.find((j) => !j.blocked && j.msg !== question?.msg);
    for (const job of cuts.length ? cuts : waiting ? [waiting] : []) job.blocked ??= "interrupted";
    // A role that was only looking has no unfinished work; it reads the message on its next call.
    this.queue.jobs = this.queue.jobs.filter((j) => !j.look);
    this.queue.running = [];
    this.writeConfig(this.config());
    for (const cut of cuts) {
      if (cut.once) this.drop(cut.msg);
      else {
        cut.handoff = true;
        this.forgetSession(cut);
      }
    }
    this.save();
  }

  /** The saved queue, without entries that are not well formed: agents can edit the file. Test: test/team-engine.test.ts */
  private loadQueue(): Queue {
    const saved = this.deps.store.read<Partial<Queue>>(this.file("queue.yaml"), {});
    const known = (name: string) => name === "you" || name === "command" || name === "app" || isRole(name);
    const jobs = (Array.isArray(saved.jobs) ? saved.jobs : []).filter(
      (j) =>
        [j?.id, j?.msg, j?.level].every(Number.isInteger) &&
        typeof j.request === "string" &&
        typeof j.role === "string" &&
        isRole(j.role) &&
        typeof j.from === "string" &&
        j.from.split(", ").every(known),
    );
    const next = Math.max(Number(saved.next) || 1, ...jobs.map((j) => Math.max(j.id, j.msg) + 1));
    for (const job of jobs) if (job.blocked && !BLOCKED.includes(job.blocked)) delete job.blocked;
    // Agents run there, so only a checkout inside this session counts.
    const own = join(this.deps.sessionDir, "worktrees") + sep;
    for (const job of jobs) if (job.cwd !== undefined && !(typeof job.cwd === "string" && resolve(job.cwd).startsWith(own))) delete job.cwd;
    // `asked` names a log file, so it is kept only when it names a role.
    const sound = (a: NonNullable<Job["asked"]>) => isRole(String(a.from)) && typeof a.request === "string" && Number.isInteger(a.id);
    for (const job of jobs) if (job.asked && !sound(job.asked)) delete job.asked;
    // The record goes into a prompt, so only a well-formed one is kept.
    const texts = (list: unknown) => Array.isArray(list) && list.every((v) => typeof v === "string");
    for (const job of jobs) if (job.cut && !(texts(job.cut.files) && texts(job.cut.commands))) delete job.cut;
    const place = (n: unknown) => Number.isInteger(n) && (n as number) >= 0;
    for (const job of jobs) {
      if (job.round !== undefined && !place(job.round)) delete job.round;
      if (job.thread !== undefined && !place(job.thread)) delete job.thread;
      if (job.about !== undefined && !place(job.about)) delete job.about;
      if (job.dm !== undefined && !isRole(String(job.dm))) delete job.dm;
    }
    const counts = Object.fromEntries(
      Object.entries(saved.counts ?? {}).filter(([msg, n]) => Number.isInteger(n) && n >= 0 && jobs.some((j) => String(j.msg) === msg)),
    );
    // A queue saved before roles worked side by side holds one number.
    const running = [saved.running].flat().filter((id): id is number => Number.isInteger(id));
    return { next, jobs, counts, running };
  }

  /** A model's context window: what it said the last time it ran, else what is assumed. Test: test/team-roles.test.ts */
  private windowOf(choice: ModelChoice): number {
    const said = this.windows()[choice.model];
    return Number.isFinite(said) && said > 0 ? said : contextWindow(choice);
  }

  /** The windows models have said, shared by every feature; a damaged file is left out. */
  private windows(): Record<string, number> {
    try {
      return this.deps.store.read<Record<string, number>>(join(this.deps.store.root, "windows.yaml"), {});
    } catch {
      return {};
    }
  }

  /** Side effect: writes windows.yaml. Test: test/team-roles.test.ts */
  private learnWindow(choice: ModelChoice, window: number): void {
    const known = this.windows();
    if (known[choice.model] !== window) this.deps.store.write(join(this.deps.store.root, "windows.yaml"), { ...known, [choice.model]: window });
  }

  /** A file of this session. Test: test/team-engine.test.ts */
  private file(name: string): string {
    return join(this.deps.sessionDir, name);
  }

  /** Writes the queue. Side effect: queue.yaml. Test: test/team-engine.test.ts */
  private save(): void {
    this.deps.store.write(this.file("queue.yaml"), this.queue);
  }

  /** The model lists and saved sessions, with defaults for what is missing. Test: test/team-engine.test.ts */
  private config(): Config {
    const saved = this.deps.store.read<Partial<Config>>(this.file("config.yaml"), {});
    const roles: Config["roles"] = {};
    for (const role of allRoles()) {
      // Agents can edit this file, so each entry is checked before it becomes an argument.
      const models = modelList(saved.roles?.[role]);
      roles[role] = models.length ? models : defaultModels(role);
    }
    // A session id becomes a program argument too.
    const sessions = Object.fromEntries(
      Object.entries(saved.sessions ?? {}).filter(
        ([, v]) => typeof v?.id === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v.id) && Number.isInteger(v.seen) && v.seen >= 0,
      ),
    );
    const members = allRoles().filter((role) => role !== LEAD && (Array.isArray(saved.members) ? saved.members : []).includes(role));
    return { roles, sessions, members };
  }

  /** Side effect: writes config.yaml. Test: test/team-engine.test.ts */
  private writeConfig(config: Config): void {
    this.deps.store.write(this.file("config.yaml"), config);
  }

  /** Puts a role in the chat; the lead role is always in it. Side effect: writes config.yaml. Test: test/team-engine.test.ts */
  private join(role: string): void {
    const config = this.config();
    if (!isRole(role) || role === LEAD || config.members.includes(role)) return;
    config.members.push(role);
    this.writeConfig(config);
  }

  /**
   * The name a role's saved session has. A role has one, except for OpenCode, which hangs when it
   * resumes from another folder than the one the session was made in. Test: test/team-engine.test.ts
   */
  private slot(role: string, cli: ModelChoice["cli"], cwd: string): string {
    return cli === "opencode" && cwd !== this.deps.project.directory ? `${role} ${cwd}` : role;
  }

  /** Forgets the session a cut-off call used. Side effect: writes config.yaml. */
  private forgetSession(job: Job): void {
    const cli = this.current(job.role).cli;
    this.setSession(this.slot(job.role, cli, job.cwd ?? this.deps.project.directory), undefined);
  }

  /** Remembers or forgets a role's CLI session. Side effect: writes config.yaml. Test: test/team-engine.test.ts */
  private setSession(role: string, session: Config["sessions"][string] | undefined): void {
    const config = this.config();
    if (session) config.sessions[role] = session;
    else delete config.sessions[role];
    this.writeConfig(config);
  }

  /** The conversation so far. Test: test/team-engine.test.ts */
  private chat(): ChatEntry[] {
    return this.deps.store.read<ChatEntry[]>(this.file("conversation.yaml"), []);
  }

  /** Adds a chat entry and returns the new length. Side effect: writes conversation.yaml. Test: test/team-engine.test.ts */
  private append(entry: Omit<ChatEntry, "at">): number {
    const chat = this.chat();
    chat.push({ at: new Date().toISOString(), ...entry });
    this.deps.store.write(this.file("conversation.yaml"), chat);
    this.deps.changed();
    return chat.length;
  }

  /** A line from the app in the chat; agents are not sent it. Side effect: as append. Test: test/team-engine.test.ts */
  notice(text: string): void {
    this.append({ from: "app", text, kind: "notice" });
  }

  /** A line for you in the chat, and a notification when the app is not in front. Side effect: as notice. */
  private alert(text: string): void {
    this.notice(text);
    this.deps.alert?.(text);
  }

  /** What compaction must keep: the compaction skill if there is one. Test: test/team-sessions.test.ts */
  private compactInstruction(): string {
    const file = join(this.deps.skills.dir, "compact.md");
    try {
      const text = existsSync(file) ? this.deps.store.readText(file).trim() : "";
      return text || DEFAULT_COMPACT;
    } catch {
      return DEFAULT_COMPACT;
    }
  }

  /** The saved topics; agents can edit the file, so each is checked. Test: test/team-sessions.test.ts */
  private loadTopics(): Topic[] {
    const saved = this.deps.store.read<Topic[]>(this.file("topics.yaml"), []);
    const sound = (Array.isArray(saved) ? saved : []).filter(
      (t) => Number.isInteger(t?.id) && isRole(String(t.from)) && isRole(String(t.to)) && typeof t.question === "string" && Array.isArray(t.log),
    );
    const text = (value: unknown) => (typeof value === "string" ? value : "none");
    for (const t of sound) {
      t.refs = (Array.isArray(t.refs) ? t.refs : []).filter((r) => typeof r === "string");
      const o = t.outcome;
      if (!o) continue;
      Object.assign(o, { decision: text(o.decision), reason: text(o.reason), changes: text(o.changes), follow_up: text(o.follow_up), assumptions: text(o.assumptions) });
    }
    return sound;
  }

  /** Writes the topics and this one's discussion log, and says in the chat when one starts or ends. Side effects: topics.yaml, discussion/. Test: test/team-sessions.test.ts */
  private saveTopics(all: Topic[], topic: Topic): void {
    this.deps.store.write(this.file("topics.yaml"), all);
    const dir = this.file("discussion");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const lines = [`# Topic ${topic.id}: ${topic.from} to ${topic.to}`, `status: ${topic.status}`, `exchanges: ${topic.exchanges}`];
    if (topic.refs.length) lines.push(`refs: ${topic.refs.join(", ")}`);
    for (const l of topic.log) lines.push("", `## ${l.from} (${new Date(l.at).toISOString()})`, l.text);
    if (topic.outcome) lines.push("", "## Outcome", `decision: ${topic.outcome.decision}`, `reason: ${topic.outcome.reason}`, `changes: ${topic.outcome.changes}`, `follow_up: ${topic.outcome.follow_up}`, `assumptions: ${topic.outcome.assumptions}`);
    if (topic.why) lines.push("", `Failed: ${topic.why}`);
    writeFileSync(join(dir, `${topic.id}-${topic.from}.md`), `${lines.join("\n")}\n`, { mode: 0o600 });
    const before = this.lastTopicStatus.get(topic.id);
    this.lastTopicStatus.set(topic.id, topic.status);
    if (before === undefined) this.join(topic.to);
    if (before === undefined) this.notice(`${topic.from} asks ${topic.to} (topic ${topic.id}): ${topic.question.slice(0, 200)}`);
    else if (before !== topic.status && ["decided", "rejected"].includes(topic.status)) {
      this.notice(`Topic ${topic.id} (${topic.from} and ${topic.to}) ${topic.status}: ${topic.outcome?.decision ?? ""}`);
    }
    this.deps.changed();
  }

  /** A topic's message to a role's main session, counted as that session's activity. Test: test/team-sessions.test.ts */
  private async mainTurn(role: string, message: string, topic: Topic) {
    this.compactor.setWindow(role, this.windowOf(this.current(role)));
    this.compactor.begin(role);
    let tokens: number | undefined;
    try {
      const out = await this.turns.main(role, message, topic);
      tokens = out.contextTokens;
      return out;
    } finally {
      this.compactor.end(role, tokens);
    }
  }

  /** The compact button. Returns what to tell you. Side effect: runs the CLI. Test: test/team-sessions.test.ts */
  async compact(role: string): Promise<string> {
    if (!isRole(role)) throw new Error(`There is no role named ${role}`);
    if (!this.compactor.reading(role)) {
      this.notice(`${role} was not compacted: it has no session yet.`);
      return "skipped: it has no session";
    }
    const outcome = await this.compactor.compact(role, "button");
    if (outcome === "done") this.notice(`${role} compacted.`);
    else if (outcome !== "failed") this.notice(`${role} was not compacted: ${outcome.slice("skipped: ".length)}.`);
    return outcome;
  }

  /**
   * Your own `/compact`, typed in the chat: it goes to the CLI session of the role you are talking
   * to exactly as typed, and what happens is the CLI's business. The role's context files are not
   * touched; the Compact buttons are what rewrites them. Side effect: runs the CLI.
   * Test: test/team-sessions.test.ts
   */
  async typedCompact(text: string, dm?: string, by = ""): Promise<void> {
    const role = dm ?? LEAD;
    this.append({ from: "you", ...(by ? { by } : {}), text, kind: "message", to: [role], ...(dm ? { dm } : {}) });
    const choice = this.current(role);
    this.compactor.setWindow(role, this.windowOf(choice));
    this.compactor.begin(role);
    let tokens: number | undefined;
    try {
      const out = await this.turns.typed(role, text);
      tokens = out.tokensAfter;
      if (!out.ok) this.notice(`${text} was not sent to ${role}: ${out.error}.`);
      else if (out.reply) this.say(role, out.reply, choice, out.usage, [], dm);
      else this.notice(`${role}: ${choiceLabel(choice)} ran ${text}.`);
    } finally {
      this.compactor.end(role, tokens);
    }
  }

  /** The compact-all button. Side effect: runs the CLI for each idle session. Test: test/team-sessions.test.ts */
  async compactAll(): Promise<void> {
    const total = await this.compactor.compactAll(allRoles());
    this.notice(`Compact all: ${total.done} compacted, ${total.skipped} skipped, ${total.failed} failed.`);
  }

  /** What starting a role's session new would lose, for you to confirm. Test: test/team-sessions.test.ts */
  newInfo(role: string): string {
    const open = this.topics.openFor(role).map((t) => `topic ${t.id} between ${t.from} and ${t.to} (${t.status})`);
    const assumed = this.topics.assumptions(role).map((a) => `topic ${a.topic}: ${a.text}`);
    return [open.length ? `${role} has open topics: ${open.join("; ")}.` : "", assumed.length ? `Open assumptions: ${assumed.join("; ")}.` : ""].filter(Boolean).join(" ");
  }

  /** The new button: forgets the role's sessions, so its next call starts from the files. Side effect: writes config.yaml. Test: test/team-sessions.test.ts */
  newSession(role: string): void {
    if (this.forget(role)) this.notice(`${role} starts a new session; its next call starts from its role file and the project files.`);
  }

  /**
   * The Refresh skill button: a new session now, from the role's skill as it is, its context files
   * and the conversation. Nothing is saved from the old one. Side effect: runs the CLI.
   * Test: test/team-roles.test.ts
   */
  async refreshSkill(role: string): Promise<void> {
    if (!this.forget(role)) return;
    const choice = this.current(role);
    this.compactor.setWindow(role, this.windowOf(choice));
    this.compactor.begin(role);
    let tokens: number | undefined;
    try {
      const out = await this.turns.refresh(role);
      tokens = out.tokensAfter;
      this.notice(out.ok ? `${role} loaded its skill and context in a new session.` : `${role} has no session now: ${out.error}. Its next call loads its skill and context.`);
    } finally {
      this.compactor.end(role, tokens);
    }
  }

  /** Forgets a role's sessions unless it is busy; says whether it did. */
  private forget(role: string): boolean {
    if (!isRole(role)) throw new Error(`There is no role named ${role}`);
    // A run that is still going would write its old session back.
    const state = this.compactor.reading(role)?.state;
    if (this.active.has(role) || state === "working" || state === "compacting") {
      this.notice(`${role} is busy, so no new session was started. Try again when it is idle.`);
      return false;
    }
    const config = this.config();
    for (const key of Object.keys(config.sessions)) if (key === role || key.startsWith(`${role} `)) delete config.sessions[key];
    this.writeConfig(config);
    this.compactor.forget(role);
    return true;
  }

  /** Whether a role has work here: a run, a queued call or an open topic. Test: test/team-roles.test.ts */
  holds(role: string): boolean {
    return this.active.has(role) || this.queue.jobs.some((j) => j.role === role || j.from === role) || this.topics.openFor(role).length > 0;
  }

  /** A role was removed: this feature lets go of it. Test: test/team-roles.test.ts */
  dropRole(role: string): void {
    this.compactor.forget(role);
  }

  /** Your decision on a topic that did not finish. Side effect: runs both roles. Test: test/team-sessions.test.ts */
  decide(id: number, text: string): Promise<void> {
    return this.topics.decide(id, text);
  }

  /** The Mac woke up: every idle deadline is worked out again. Test: test/team-sessions.test.ts */
  powerResumed(): void {
    this.compactor.wake();
    this.topics.sweep();
  }

  /** Resolves when no topic is running. Test: test/team-sessions.test.ts */
  topicsSettled(): Promise<unknown> {
    return this.topics.settled();
  }

  /**
   * The owner's message. In a role's private chat it goes to that role. In the feature's or the
   * project's chat every role reads it: the named ones answer in its thread, the others answer or
   * react. A reply in a thread goes to the roles named, else those already in it.
   * `dm` is the role whose private chat it was written in, `by` the writer's name. Returns the
   * private chat it is in now, which another role's name can change.
   * Side effects: writes it and starts runs. Test: test/team-engine.test.ts, test/team-channels.test.ts
   */
  send(text: string, thread?: number, dm?: string, by = ""): string | undefined {
    const message = text.trim();
    if (dm !== undefined && !isRole(dm)) throw new Error("This role is not available for direct chat.");
    if (!message) return dm;
    const chat = this.chat();
    const top = thread === undefined ? undefined : chat[thread];
    const root = top && top.kind === "message" && !top.dm && top.thread === undefined ? thread : undefined;
    const { roles, unknown } = ownerTargets(message);
    const from = dm;
    if (root !== undefined) dm = undefined;
    // A reply where a role is waiting for you answers it: in the thread or the private chat it
    // asked in, or by name. A command's helper asks in the open chat, outside any thread.
    const pending = this.queue.jobs.find((j) => {
      if (!j.question) return false;
      if (root !== undefined) return j.thread === root;
      if (dm) return j.thread === undefined && j.dm === dm;
      return roles.length ? roles.includes(j.role) : !this.deps.everyone || (j.thread === undefined && !j.dm);
    });
    const answers = !!pending && !unknown.length && roles.every((r) => r === pending.role);
    let targets: string[];
    let named = roles;
    if (answers) targets = [pending!.role];
    else if (dm) targets = roles.length ? roles : unknown.length ? [] : [dm];
    else if (unknown.length && !roles.length) targets = [];
    else if (root !== undefined) {
      const inThread = chat.filter((e, i) => (i === root || e.thread === root) && e.kind === "message" && isRole(e.from));
      const asked = [...inThread].reverse().find((e) => WAITING.test(e.text));
      const there = [...new Set(inThread.map((e) => e.from))];
      targets = roles.length ? roles : asked ? [asked.from] : there.length ? there : [LEAD];
      if (!roles.length && targets.length === 1) named = targets;
    } else {
      targets = this.deps.everyone ? allRoles() : roles.length ? roles : [LEAD];
      if (!this.deps.everyone) named = targets;
    }
    // A private chat stays private unless you name several roles, which puts it in the open chat.
    const private_ = dm && (answers ? dm : targets.length === 1 ? targets[0] : undefined);
    const channel = !private_ && root === undefined;
    const length = this.append({
      from: "you",
      ...(by ? { by } : {}),
      text: message,
      kind: "message",
      to: channel && !answers ? (roles.length ? roles : [LEAD]) : targets,
      ...(private_ ? { dm: private_ } : root === undefined ? { channel: true } : { thread: root }),
    });
    const about = length - 1;
    if (answers) {
      pending!.request = message;
      pending!.question = false;
      pending!.about = about;
      this.audit("from.user", pending!.role);
      this.save();
      this.pump();
      return from;
    }
    unknown.forEach((name) => this.notice(`There is no role named ${name}.`));
    if (!targets.length) return from;
    const msg = this.queue.next++;
    // Named roles first: they have the message to answer.
    for (const role of [...targets].sort((a, b) => Number(named.includes(b)) - Number(named.includes(a)))) {
      const look = !private_ && !named.includes(role);
      this.audit("from.user", role);
      if (!look) this.join(role);
      this.queue.jobs.push({
        id: this.queue.next++,
        msg,
        role,
        from: "you",
        request: message,
        level: 1,
        ...(private_ ? { dm: private_ } : { thread: root ?? about }),
        about,
        ...(look ? { look: true } : {}),
      });
    }
    this.save();
    this.pump();
    // A message to another role moves the private chat with it.
    return dm ? private_ : from;
  }

  /** Puts your reaction on a message, or takes it off. Side effect: writes the chat. Test: test/team-channels.test.ts */
  react(entry: number, emoji: string, by = "you", toggle = true): void {
    const chat = this.chat();
    const target = chat[entry];
    if (!target || target.kind !== "message" || !EMOJI.includes(emoji)) return;
    const given = target.reactions?.[emoji] ?? [];
    const has = given.includes(by);
    if (has && !toggle) return;
    const next = has ? given.filter((name) => name !== by) : [...given, by];
    target.reactions = { ...target.reactions, [emoji]: next };
    if (!next.length) delete target.reactions[emoji];
    this.deps.store.write(this.file("conversation.yaml"), chat);
    this.deps.changed();
  }

  /**
   * `/discuss`: every member but the lead role gives one view, then it sums up and asks you to decide. Side
   * effects: writes the chat and queue, starts runs. Test: test/team-engine.test.ts
   */
  discuss(topic: string, by = ""): void {
    const subject = topic.trim();
    if (!subject) return this.notice("Say what to discuss: /discuss <topic>.");
    const { members } = this.config();
    if (!members.length) return this.notice(`Only ${LEAD} is in this chat. Bring a role in with @, for example @qa, then /discuss again.`);
    const about = this.append({ from: "you", ...(by ? { by } : {}), text: `/discuss ${subject}`, kind: "message", channel: true, to: allRoles().filter((r) => r === LEAD || members.includes(r)) }) - 1;
    const msg = this.queue.next++;
    const ask = (role: string, request: string) =>
      this.queue.jobs.push({ id: this.queue.next++, msg, role, from: "you", request, level: 1, discussion: true, thread: about, about });
    for (const role of allRoles().filter((r) => members.includes(r))) {
      ask(role, `Team discussion. Give your view on this from your own domain, once: ${subject}`);
    }
    ask(LEAD, `Sum up the views above and ask the owner to decide: ${subject}`);
    this.save();
    this.pump();
  }

  /** Your waiting messages to a working role that may cut in. Test: test/team-engine.test.ts */
  private cutIns(role: string): Job[] {
    const running = this.active.get(role)?.job;
    if (!running || running.command || running.discussion) return [];
    const held = new Set(this.queue.jobs.filter((j) => j.blocked || j.question).map((j) => j.msg));
    return this.queue.jobs.filter(
      (j) => j.role === role && j.from === "you" && j.level === 1 && j.msg !== running.msg && !held.has(j.msg) && !j.report && !j.command && !j.discussion && !j.look,
    );
  }

  /** Stops a working role and starts your waiting message to it. Side effect: kills the run. Test: test/team-engine.test.ts */
  interrupt(role?: string): void {
    const name = role ?? [...this.active.keys()].find((r) => this.cutIns(r).length);
    if (!name) return;
    const [next] = this.cutIns(name);
    const active = this.active.get(name);
    if (!next || !active) return;
    this.queue.jobs = [next, ...this.queue.jobs.filter((j) => j !== next)];
    this.save();
    // With no run to kill (it waits for the folder, or is between two models) the call ends itself.
    active.cutBy = next;
    active.handle?.stop("interrupt");
  }

  /** A role call for a command; `wake` starts it, after the command has noted its number. Test: test/team-command-run.test.ts */
  request(role: string, text: string, cwd?: string, once = false): number {
    const msg = this.queue.next++;
    this.queue.jobs.push({ id: this.queue.next++, msg, role, from: "command", request: text, level: 1, command: true, cwd, once });
    this.save();
    return msg;
  }

  /**
   * The role's last answer once its whole chain has ended; undefined when it was dropped.
   * Test: test/team-command-run.test.ts
   */
  result(msg: number): Promise<string | undefined> {
    return new Promise((resolve) => {
      this.waiters.set(msg, resolve);
      this.settle(msg);
    });
  }

  /** Whether calls of this request are still queued. Test: test/team-command-run.test.ts */
  has(msg: number): boolean {
    return this.queue.jobs.some((j) => j.msg === msg);
  }

  /** Lets a request's waiting calls run again. Side effect: may start runs. Test: test/team-command-run.test.ts */
  resume(msg: number): void {
    for (const job of this.queue.jobs.filter((j) => j.msg === msg && j.blocked)) {
      delete job.blocked;
      delete job.why;
    }
    this.save();
    this.wake();
  }

  /** Drops a request, stopping its run. Side effect: kills the run. Test: test/team-command-run.test.ts */
  cancel(msg: number): void {
    for (const active of this.active.values()) {
      if (active.job.msg !== msg) continue;
      active.stop = true;
      active.handle?.stop("stop");
    }
    this.drop(msg);
  }

  /** Looks at the queue again. Side effect: may start runs. Test: test/team-command-run.test.ts */
  wake(): void {
    this.deps.changed();
    this.pump();
  }

  /** The request that is waiting for you, if any. Test: test/team-command-run.test.ts */
  waitingMsg(): number | undefined {
    return this.queue.jobs.find((j) => j.blocked)?.msg;
  }

  /** Answers whoever waits for a request that has no calls left. Test: test/team-command-run.test.ts */
  private settle(msg: number): void {
    const resolve = this.waiters.get(msg);
    if (!resolve || this.has(msg)) return;
    this.waiters.delete(msg);
    const reply = this.replies.get(msg);
    this.replies.delete(msg);
    resolve(reply);
  }

  /** A role's agents: the primary, then its fallbacks in order. Test: test/team-command-run.test.ts */
  models(role: string): ModelChoice[] {
    return this.config().roles[role] ?? [];
  }

  /**
   * The agent a role runs on now: its primary, or the first fallback while the ones before it are
   * marked not available. With all marked it is the primary. Test: test/team-engine.test.ts
   */
  current(role: string): ModelChoice {
    const models = this.config().roles[role];
    return models.find((c) => !this.deps.availability.get(choiceKey(c))) ?? models[0];
  }

  /** Shows a message of a role that a command ran outside the queue. Side effect: writes the chat. */
  say(role: string, text: string, choice: ModelChoice, usage?: TokenUse, to: string[] = [], dm?: string): void {
    this.append({ from: role, text, kind: "message", to, model: choiceLabel(choice), api: this.deps.api(choice), ...(usage ? { tokens: usage } : {}), ...(dm ? { dm } : {}) });
  }

  /** Your own line to a command, shown in the chat. Side effect: writes the chat. */
  owner(text: string, by = ""): void {
    this.append({ from: "you", ...(by ? { by } : {}), text, kind: "message" });
  }

  /**
   * Stops one working role, or all of them, or drops the request that is waiting.
   * Side effect: kills the runs. Test: test/team-engine.test.ts
   */
  stop(role?: string): void {
    const working = [...this.active.values()].filter((a) => !role || a.job.role === role);
    const running = working.filter((a) => a.handle);
    if (running.length) {
      for (const active of running) {
        active.stop = true;
        active.handle!.stop("stop");
      }
      return;
    }
    const waiting = this.queue.jobs.find((j) => (j.blocked || j.question) && (!role || j.role === role));
    if (waiting) {
      this.cancel(waiting.msg);
      return this.notice(`Dropped the unfinished request for ${waiting.role}.`);
    }
    // Still waiting for the folder: take it off the list now.
    for (const active of working) {
      active.stop = true;
      this.discard(active.job);
    }
  }

  /** Takes one call off the queue; what else its message asked for stays. */
  private leave(job: Job): void {
    this.queue.jobs = this.queue.jobs.filter((j) => j !== job);
    if (!this.queue.jobs.some((j) => j.msg === job.msg)) delete this.queue.counts[job.msg];
    this.save();
    this.deps.changed();
    this.settle(job.msg);
  }

  /** Takes a stopped call off the queue: with it the whole request, unless another of its calls is at work. */
  private discard(job: Job): void {
    if (job.look) return this.leave(job);
    const others = [...this.active.values()].some((a) => a.job !== job && !a.stop && a.job.msg === job.msg);
    if (!others) return this.drop(job.msg);
    this.queue.jobs = this.queue.jobs.filter((j) => j !== job);
    this.save();
    this.deps.changed();
  }

  /** Legacy switch action. Stops the calls and waits for a selection. Side effect: kills the runs. Test: test/team-engine.test.ts */
  switchModel(): void {
    for (const active of this.active.values()) active.handle?.stop("switch");
  }

  /** Runs an interrupted or failed call again. Test: test/team-engine.test.ts */
  retry(): void {
    this.unblock();
  }

  /** Uses a role's models again now, and runs what was waiting for one. Test: test/team-engine.test.ts */
  tryAgain(role?: string): void {
    const name = role ?? this.queue.jobs.find((j) => j.blocked)?.role;
    if (name && isRole(name)) this.deps.availability.clear(this.config().roles[name].map(choiceKey));
    if (!role) this.unblock();
    else this.deps.changed();
  }

  /** Lets the first waiting call run again. Side effect: may start runs. Test: test/team-engine.test.ts */
  private unblock(): void {
    const job = this.queue.jobs.find((j) => j.blocked);
    if (!job) return;
    delete job.blocked;
    delete job.why;
    this.save();
    this.deps.changed();
    this.pump();
  }

  /** Saves a role's model list, first one in use. Side effect: writes config.yaml. Test: test/team-engine.test.ts */
  setModels(role: string, models: unknown): void {
    const valid = modelList(models, Infinity);
    if (!isRole(role) || !valid.length) throw new Error("A role needs at least one model");
    if (valid.length > MAX_MODELS) throw new Error(`A role has one primary agent and at most ${MAX_MODELS - 1} fallbacks`);
    const config = this.config();
    const old = config.roles[role][0];
    const next = valid[0];
    const record = config.sessions[role];
    if (record && record.key === choiceKey(old) && old.cli === next.cli && old.account === next.account) record.key = choiceKey(next);
    this.audit("model", role, next, record?.id, choiceKey(old));
    config.roles[role] = valid;
    this.writeConfig(config);
    this.deps.changed();
  }

  /** Validate the selected provider without sending it project content. Serialize with role turns. */
  async changeModels(role: string, models: unknown): Promise<void> {
    const next = Array.isArray(models) && validChoice(models[0]);
    const free = (Array.isArray(models) ? models : []).some((m) => /(?:^|[-/:])free\b/i.test(String(m?.model)));
    if (!isRole(role) || !next || free) throw new Error("Choose a valid paid model.");
    await this.deps.lock(this.deps.project.directory, async () => {
      const old = this.models(role)[0];
      if (choiceKey(old) === choiceKey(next) && old.effort === next.effort) return this.setModels(role, models);
      const folder = mkdtempSync(join(tmpdir(), "aid-check-"));
      try {
        const ready = await this.deps.ready(next.cli, next);
        if (!ready.ok) throw new Error(ready.why);
        const probe = await this.deps.run({ role, choice: next, cwd: folder, extraDirs: [], readOnly: true, prompt: "Reply with exactly one word: ready" }, () => {}).result;
        if (probe.reply?.trim() !== "ready") throw new Error("Model check failed. Kept the current model.");
        this.audit("test", role, next, undefined, "ready");
        const record = this.config().sessions[role];
        // A session another model left (an older fallback) cannot be resumed with this one.
        if (record && record.key !== choiceKey(old)) {
          this.setSession(role, undefined);
          this.compactor.forget(role);
        } else if (record && (old.cli !== next.cli || old.account !== next.account)) {
          const cwd = this.deps.project.directory;
          if (linkedContext(cwd, role)) throw new Error(`${contextDir(cwd, role)} is reached through a link. Kept the current model.`);
          this.audit("continue", role, old, record.id);
          // The other AI cannot resume this session: the role puts what it knows into its context files.
          const saved = await this.deps.run({ role, choice: old, cwd, extraDirs: [], sessionId: record.id, prompt: savePrompt(cwd, role, this.compactInstruction()) }, () => {}).result;
          if (!saved.reply?.trim() || !readContext(cwd, role)) {
            throw new Error(`${role} saved no context in ${contextDir(cwd, role)}. Kept the current model. To switch without the old session, press New session for ${role}, then switch.`);
          }
          this.audit("report", role, old, record.id, "context");
          const request = "Continue from your context files above. Check the actual state before continuing. Reply ready only.";
          const prompt = buildPrompt({ role, project: this.deps.project, sessionDir: this.deps.sessionDir, roleFile: this.deps.skills.roleFile(role, next.cli), chat: [], from: "app", request });
          const seed = await this.deps.run({ role, choice: next, cwd, extraDirs: [this.deps.skills.dir], prompt }, () => {}).result;
          if (!seed.sessionId || !seed.reply) throw new Error("Handover failed. Kept the current model.");
          this.audit("start", role, next, seed.sessionId);
          this.setSession(role, { key: choiceKey(next), id: seed.sessionId, seen: record.seen, compacted: true });
          this.audit("compact", role, next, seed.sessionId, record.id);
          this.compactor.forget(role);
          this.compactor.restore(role, Date.now(), true, seed.context, this.windowOf(next));
        }
        this.setModels(role, models);
        this.notice(role + " switched to " + choiceLabel(next) + ". Model check passed.");
      } catch (error) {
        this.audit("failed", role, next);
        throw error;
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    }, role);
  }

  /** Ends the running call without losing it; used when the app quits. Test: test/team-engine.test.ts */
  shutdown(): void {
    this.closed = true;
    if (this.sweeper) clearInterval(this.sweeper);
    for (const active of this.active.values()) active.handle?.stop("quit");
  }

  /** Resolves when nothing more will run without the owner. Test: test/team-engine.test.ts */
  settled(): Promise<void> {
    return this.pumping ?? Promise.resolve();
  }

  /** Everything the window shows for this session. Test: test/team-engine.test.ts */
  view(): SessionView {
    const config = this.config();
    const job = this.queue.jobs.find((j) => j.blocked);
    const texts: Record<Waiting["kind"], string> = {
      "no-model": `No model is available for ${job?.role}.`,
      interrupted: `${job?.role} was interrupted.`,
      problem: `${job?.role} could not run: ${job?.why}`,
    };
    const roles: RoleView[] = allRoles().map((name) => {
      const models: ModelView[] = config.roles[name].map((choice) => {
        const account = this.deps.account?.(choice);
        return {
          ...choice,
          api: this.deps.api(choice),
          ...this.deps.availability.get(choiceKey(choice)),
          ...(account ? { accountName: account.name } : {}),
          ...(account?.problem ? { problem: account.problem } : {}),
        };
      });
      const using = Math.max(0, models.findIndex((m) => !m.until));
      const stuck = models.every((m) => m.until || m.problem) || (job?.role === name && job.blocked === "no-model");
      const reading: Reading | undefined = this.compactor.reading(name);
      const session = reading && { state: reading.state, deadlineAt: reading.deadlineAt, percent: reading.percent, forked: reading.forked, alert: reading.alert };
      const member = name === LEAD || config.members.includes(name);
      return { name, state: this.active.has(name) ? "working" : stuck ? "blocked" : "free", models, using, session, loses: this.newInfo(name), member };
    });
    const working = [...this.active.values()].filter((a) => a.handle && a.choice);
    const busy = new Set(working.map((a) => a.job.id));
    const chat = this.chat();
    const question = this.queue.jobs.find((j) => j.question);
    // A role that ended its private turn with a question holds no call: it asks until you write again.
    const since = chat.slice(chat.findLastIndex((e) => e.from === "you") + 1);
    const inPrivate = question ? undefined : since.find((e) => e.dm === e.from && WAITING.test(e.text))?.from;
    return {
      asking: question?.role ?? inPrivate,
      askingThread: question?.thread,
      askingDm: question?.dm ?? inPrivate,
      chat: chat.map((e) => ({ ...e, to: audience(e) })),
      roles,
      running: working.map(({ job: { role }, choice }) => ({ role, model: choice!, api: this.deps.api(choice!), waiting: this.cutIns(role).length })),
      waiting: job?.blocked ? { kind: job.blocked, role: job.role, text: texts[job.blocked], msg: job.msg } : undefined,
      queued: this.queue.jobs.filter((j) => !j.blocked && !busy.has(j.id)).length,
      topics: this.topics.list().map(({ id, from, to, question, status, exchanges }) => ({ id, from, to, question: question.slice(0, 200), status, exchanges })),
    };
  }

  /** Removes everything one owner message asked for. Side effect: writes queue.yaml. Test: test/team-engine.test.ts */
  private drop(msg: number): void {
    this.queue.jobs = this.queue.jobs.filter((j) => j.msg !== msg);
    delete this.queue.counts[msg];
    this.save();
    this.deps.changed();
    this.replies.delete(msg);
    this.settle(msg);
  }

  /** Makes a call wait for the owner. Side effect: writes queue.yaml. Test: test/team-engine.test.ts */
  private block(job: Job, kind: Waiting["kind"], why?: string): void {
    // A role that was only looking never holds a chat up, and nothing waits for you.
    if (job.look) {
      this.queue.running = this.queue.running.filter((id) => id !== job.id);
      this.notice(`${job.role} did not see the message: ${why ?? "no model is available"}.`);
      return this.leave(job);
    }
    job.blocked = kind;
    job.why = why;
    this.queue.running = this.queue.running.filter((id) => id !== job.id);
    this.save();
    this.deps.changed();
    if (job.command) this.hooks?.blocked(job.msg, kind);
  }

  /** Starts working through the queue unless already doing so. Side effect: runs CLIs. Test: test/team-engine.test.ts */
  private pump(): void {
    if (this.closed) return;
    if (this.pumping) {
      this.again = true;
      this.nudge?.();
      return;
    }
    this.pumping = this.drain()
      // Only a session file that cannot be written gets here; the next action tries again.
      .catch(() => {})
      .finally(() => {
        this.pumping = undefined;
        this.deps.changed();
        // A command can add its next call between the last look and here.
        if (this.again) {
          this.again = false;
          this.pump();
        }
      });
  }

  /** The first queued call that can start now. */
  private ready(): Job | undefined {
    // A waiting request holds back the rest of its own chain, not your later messages.
    const held = new Set(this.queue.jobs.filter((j) => j.blocked || j.question).map((j) => j.msg));
    return this.queue.jobs.find(
      (job, i) =>
        !this.active.has(job.role) &&
        !held.has(job.msg) &&
        (!job.command || (this.hooks?.mayRun(job.msg) ?? true)) &&
        // A report, and the summing up of a discussion, come after the calls they are about.
        !((job.report || (job.discussion && job.role === LEAD)) && this.queue.jobs.slice(0, i).some((other) => other.msg === job.msg)),
    );
  }

  /** Runs every call that can run, side by side across roles, until none is left. Test: test/team-engine.test.ts */
  private async drain(): Promise<void> {
    const runs = new Set<Promise<void>>();
    for (;;) {
      for (let job = this.ready(); job && !this.closed; job = this.ready()) {
        const started = job;
        const run: Promise<void> = this.step(started)
          .catch((error) => this.block(started, "problem", error instanceof Error ? error.message : String(error)))
          .catch(() => {})
          .finally(() => runs.delete(run));
        runs.add(run);
      }
      if (!runs.size) return;
      // Until a call ends, or something is added to the queue.
      await new Promise<void>((resolve) => {
        this.nudge = resolve;
        void Promise.race(runs).then(() => resolve());
      });
      this.nudge = undefined;
    }
  }

  /** One queued call: the run, and what its outcome means. Test: test/team-engine.test.ts */
  private async step(job: Job): Promise<void> {
    // A command has its own ceiling, and a role that only looks is not counted.
    if (!job.look && !job.command) {
      const used = this.queue.counts[job.msg] ?? 0;
      const going = [...this.active.values()].filter((a) => a.job.msg === job.msg && !a.job.look).length;
      if (used + going >= MAX_RUNS) {
        this.queue.running = this.queue.running.filter((id) => id !== job.id);
        this.notice(`This message reached ${MAX_RUNS} runs, so ${job.role}'s turn was not run. Send it yourself if you want it.`);
        return this.leave(job);
      }
    }
    const active: Active = { job };
    this.active.set(job.role, active);
    let outcome: Outcome;
    try {
      // Asked before the project is taken, so another feature is not kept waiting by a dialog.
      // A role that is only looking is not asked for a folder: without one it writes no documents.
      const why = job.look ? "" : await this.deps.needDocuments?.(job.role);
      if (why) return this.block(job, "problem", why);
      // A command's call in the project folder has it to itself; the rest share it, one per role.
      const share = job.command && !job.cwd ? undefined : job.role;
      outcome = await this.deps.lock(this.deps.project.directory, () => this.call(job, active), share);
    } finally {
      this.active.delete(job.role);
    }
    if (outcome === "quit") {
      // Nothing more runs once a run has been cut by quitting.
      this.closed = true;
      return;
    }
    this.queue.running = this.queue.running.filter((id) => id !== job.id);
    if (outcome === "no-model") return this.block(job, "no-model");
    if (outcome === "interrupted") {
      const next = active.cutBy!;
      // The role's file may still hold an earlier task when this one never started a run.
      const record = this.deps.store.read<Progress | undefined>(this.file(`${job.role}.yaml`), undefined);
      next.cut = record?.request === job.request ? record : undefined;
      // As after any cut-off run, the role starts again from the files.
      this.forgetSession(job);
      this.discard(job);
      return this.notice(`Interrupted ${job.role}.`);
    }
    if (outcome === "stopped") {
      this.discard(job);
      return this.notice(`Stopped ${job.role}.`);
    }
    this.finish(job, outcome);
  }

  /**
   * Writes one `@` and its answer. A role that asked others on the way answers again later, and
   * that answer replaces the earlier one. Side effect: writes {from}-to-{to}.yaml.
   * Test: test/team-engine.test.ts
   */
  private logAnswer({ from, request, id }: NonNullable<Job["asked"]>, to: string, answer: string): void {
    const file = this.file(`${from}-to-${to}.yaml`);
    const entries = this.deps.store.read<{ id?: number }[]>(file, []);
    // The id, not the words: the same thing can be asked twice while the first still waits.
    const earlier = entries.findIndex((e) => e?.id === id);
    const entry = { id, at: new Date().toISOString(), request, answer };
    if (earlier < 0) entries.push(entry);
    else entries[earlier] = entry;
    this.deps.store.write(file, entries);
  }

  /** Records a reply and queues what it asks for. Side effects: writes the chat, queue and logs. Test: test/team-engine.test.ts */
  private finish(job: Job, { reply, choice, sessionId, seen, total, refused, usage, reaction, prior, untracked }: Exclude<Outcome, string>): void {
    const { role } = job;
    const slot = this.slot(role, choice.cli, job.cwd ?? this.deps.project.directory);
    if (job.look && passes(reply, reaction)) {
      this.react(job.about ?? -1, "eyes", role, false);
      this.audit("react", role, choice, sessionId);
      if (sessionId) this.setSession(slot, { key: choiceKey(choice), id: sessionId, seen, ...(total === undefined ? {} : { total }) });
      // Its record of its last task stays.
      if (prior) this.deps.store.write(this.file(`${role}.yaml`), prior);
      else rmSync(this.file(`${role}.yaml`), { force: true });
      // A role that has only looked is not compacted for being idle: that would cost two runs.
      if (untracked) this.compactor.forget(role);
      return this.leave(job);
    }
    if (reaction) this.react(job.about ?? -1, reaction, role, false);
    if (job.thread !== undefined) this.join(role);
    this.queue.counts[job.msg] = (this.queue.counts[job.msg] ?? 0) + 1;
    // The one who asked reads the answer too; nobody else is told.
    const asker = job.report ? job.asked?.from : isRole(job.from) ? job.from : job.discussion && role !== LEAD ? LEAD : undefined;
    const place = { ...(job.thread === undefined ? {} : { thread: job.thread }), ...(job.dm ? { dm: job.dm } : {}) };
    const about = this.append({ from: role, text: reply, kind: "message", to: asker ? [asker] : [], model: choiceLabel(choice), api: this.deps.api(choice), ...(usage ? { tokens: usage } : {}), ...place }) - 1;
    if (job.level === 1 && job.command) this.replies.set(job.msg, reply);
    // What arrived while it ran is sent next time.
    const waiting = WAITING.test(reply);
    this.audit("report", role, choice, sessionId, waiting ? "waiting for user" : /^Result:\s*(blocked|partly done)/im.exec(reply)?.[1] ?? "done");
    this.audit("to.user", role);
    if (sessionId) this.setSession(slot, { key: choiceKey(choice), id: sessionId, seen, ...(total === undefined ? {} : { total }) });
    if (waiting && job.level > 1) {
      // Keep the parent and its pending report behind this helper until the user replies.
      job.question = true;
      this.save();
      return;
    }
    // Whose request this reply answers, if a role asked.
    const byRole = isRole(job.from);
    const asked = job.report ? job.asked : byRole ? { from: job.from, request: job.request, id: job.id } : undefined;
    if (asked) this.logAnswer(asked, role, reply);

    let requests = job.discussion ? [] : agentRequests(reply);
    if (requests.length && job.level >= MAX_LEVELS) {
      this.notice(`The chain reached ${MAX_LEVELS} levels, so ${role}'s request was not run. Send it yourself if you want it.`);
      requests = [];
    }
    const round = (job.round ?? 0) + 1;
    if (requests.length && round > MAX_ROUNDS) {
      this.notice(`${role} asked again ${MAX_ROUNDS} times, so its last request was not run. Send it yourself if you want it.`);
      requests = [];
    }
    const allowed = requests.filter((r) => {
      if (mayCall(role, r.role)) {
        this.join(r.role);
        return true;
      }
      this.notice(isRole(r.role) ? `${role} may not ask ${r.role}.` : `There is no role named ${r.role}.`);
      return false;
    });
    const next: Job[] = allowed.map((r) => ({
      id: this.queue.next++,
      msg: job.msg,
      role: r.role,
      from: role,
      request: r.request,
      level: job.level + 1,
      command: job.command,
      cwd: job.cwd,
      ...place,
      about,
    }));
    if (next.length) {
      const from = allowed.map((r) => r.role).join(", ");
      const report = { id: this.queue.next++, msg: job.msg, role, from, request: REPORT, level: job.level, report: true, round, asked, ...place, about };
      next.push({ ...report, command: job.command, cwd: job.cwd });
    }
    if (refused?.length && round <= MAX_ROUNDS) {
      // A tool would answer at once; a written request is answered with the role's next call.
      const request = `The app did not do what your reply asked with a Team line:\n- ${refused.join("\n- ")}`;
      refused.forEach((why) => this.notice(`${role}, ${why}`));
      next.unshift({ id: this.queue.next++, msg: job.msg, role, from: "app", request, level: job.level, report: true, round, asked, command: job.command, cwd: job.cwd, ...place, about });
    }
    const at = this.queue.jobs.indexOf(job);
    if (at >= 0) this.queue.jobs.splice(at, 1, ...next);
    if (!this.queue.jobs.some((j) => j.msg === job.msg)) delete this.queue.counts[job.msg];
    this.save();
    this.settle(job.msg);
  }

  /**
   * One call on the role's primary agent, or on the first fallback that can run: a limit or an
   * error moves to the next one. Only the last one left gets a second try, so this ends. Side effects: runs CLIs, writes the role's file and its session.
   * Test: test/team-engine.test.ts
   */
  private async call(job: Job, active: Active): Promise<Outcome> {
    const { deps } = this;
    const { role } = job;
    const tried = new Set<string>();
    const failures = new Map<string, number>();
    const cancelled = () => (this.closed ? "quit" : active.cutBy ? "interrupted" : active.stop ? "stopped" : undefined);
    for (;;) {
      if (cancelled()) return cancelled()!;
      // Checked before every run, so a moved folder is not counted against a model.
      if (!existsSync(deps.project.directory)) throw new Error(`the project folder ${deps.project.directory} is not there`);
      if (job.cwd && !existsSync(job.cwd)) throw new Error(`the checkout ${job.cwd} is not there`);
      const usable = this.config().roles[role].filter((c) => !tried.has(choiceKey(c)) && !deps.availability.get(choiceKey(c)));
      const choice = usable[0];
      if (!choice) return "no-model";
      const key = choiceKey(choice);
      const ready = await deps.ready(choice.cli, choice);
      if (cancelled()) return cancelled()!;
      if (!ready.ok) {
        this.audit("failed", role, choice);
        tried.add(key);
        this.notice(choiceLabel(choice) + " is " + ready.why);
        continue;
      }

      const cwd = job.cwd ?? deps.project.directory;
      const slot = this.slot(role, choice.cli, cwd);
      const record = this.config().sessions[slot];
      const resume = record?.key === key ? record : undefined;
      const chat = this.chat();
      const own = (entries: ChatEntry[]) => entries.filter((e) => visibleTo(e, role));
      const file = this.file(`${role}.yaml`);
      const saved = job.handoff ? deps.store.read<Progress | undefined>(file, undefined) : undefined;
      // The role's record may be of an earlier, finished task.
      const before = saved?.request === job.request && saved.status !== "done" ? saved : undefined;
      const git = job.handoff ? await deps.gitState(cwd) : "";
      if (cancelled()) return cancelled()!;
      const prior = job.look ? deps.store.read<Progress | undefined>(file, undefined) : undefined;
      const prompt = buildPrompt({
        role,
        project: deps.project,
        sessionDir: deps.sessionDir,
        roleFile: resume ? undefined : deps.skills.roleFile(role, choice.cli),
        // A resumed session already holds its own replies.
        chat: resume ? own(chat.slice(resume.seen)).filter((e) => e.from !== role) : own(chat),
        from: job.from,
        // A compacted session is told what is still open for it.
        request: [resume?.compacted ? this.turns.openLine(role) : "", resume ? (deps.documentsNote?.(role) ?? "") : "", this.where(job), job.request].filter(Boolean).join("\n\n"),
        handoff: job.handoff ? { record: before, git } : undefined,
        record: resume || job.handoff || job.cut ? undefined : deps.store.read<Progress | undefined>(file, undefined),
        interrupted: job.cut,
      });
      const progress: Progress = {
        request: job.request,
        from: job.from,
        model: key,
        status: "running",
        files: before?.files ?? [],
        commands: before?.commands ?? [],
        lastMessage: before?.lastMessage ?? "",
        response: "",
      };
      deps.store.write(file, progress);
      if (!this.queue.running.includes(job.id)) this.queue.running.push(job.id);
      this.save();

      const tokens: Tokens = {};
      let session = resume?.id;
      // The role's own session (not a command's checkout) is the one the idle timer and the 60% rule watch.
      const watched = slot === role;
      const untracked = !this.compactor.reading(role);
      if (watched) {
        this.compactor.setWindow(role, this.windowOf(choice));
        this.compactor.begin(role);
      }
      const tools = job.discussion ? undefined : this.turns.tools(role, "main");
      // agy cannot be given the tools for one run, so it writes them as lines of its reply.
      const written = choice.cli === "agy" && tools !== undefined;
      let refused: string[] = [];
      let ran: RunResult | undefined;
      try {
        this.audit(resume ? "continue" : "start", role, choice, resume?.id);
        const handle = deps.run(
          { role, choice, prompt: written ? `${prompt}\n\n${TEAM_LINES}` : prompt, sessionId: resume?.id, cwd, extraDirs: [deps.sessionDir, deps.skills.dir], team: written ? undefined : tools?.team, thread: job.thread, dm: job.dm },
          (update) => {
            if ("session" in update) session = update.session;
            if ("tokens" in update) Object.assign(tokens, { count: (update.total ? 0 : tokens.count ?? 0) + update.tokens, total: update.total });
            else this.track(job, slot, key, chat.length, progress, update);
          },
        );
        active.choice = choice;
        active.handle = handle;
        deps.changed();
        ran = await handle.result;
        if (written && ran.reply) {
          const read = await this.turns.lines(tools!.state, ran.reply);
          ran = { ...ran, reply: read.reply };
          refused = read.refused;
        }
      } finally {
        // A question asked in a run that failed is not asked.
        if (tools && !ran?.reply) tools.state.asked = undefined;
        tools?.finish();
      }
      const reaction = tools?.state.reaction;
      // A role that only reacted may end its turn with nothing said.
      const quiet = job.look && reaction && !ran.reply && !ran.stopped && !ran.limit && !ran.error;
      const result: RunResult = quiet ? { ...ran, reply: "not related" } : ran;
      active.handle = undefined;
      if (watched) {
        if (result.window) {
          this.learnWindow(choice, result.window);
          this.compactor.setWindow(role, result.window);
        }
        // Only a CLI that says the size of its last request: a whole turn's total is not the context.
        this.compactor.end(role, result.context);
      }
      this.hooks?.ran(job.msg, { role, choice, sessionId: session, tokens });

      progress.status = result.reply ? "done" : result.stopped === "quit" ? "interrupted" : result.stopped === "stop" || result.stopped === "interrupt" ? "stopped" : "failed";
      progress.response = result.reply ?? "";
      deps.store.write(file, progress);
      if (result.reply) {
        const problems = [...docProblems(deps.project.directory, role, progress.files, deps.documentFolders?.() ?? {}), ...templateProblems(deps.project.directory, progress.files)];
        if (problems.length) this.notice(`${role}'s documents: ${problems.join("; ")}.`);
        return { reply: result.reply, choice, sessionId: result.sessionId ?? session, seen: chat.length, total: tokens.total ? tokens.count : undefined, refused, usage: result.usage, reaction, prior, untracked };
      }
      this.audit("failed", role, choice, session);
      if (result.stopped === "quit") return "quit";
      if (result.stopped === "stop") return "stopped";
      if (result.stopped === "interrupt") return "interrupted";
      if (job.once) {
        this.notice("One-time test interrupted. Check the PR before requesting another run.");
        return "stopped";
      }

      // Whoever goes on starts fresh from the files: a cut-off or lost session is not resumed.
      if (!result.limit) this.setSession(slot, undefined);
      job.handoff = true;
      this.save();
      const now = deps.availability.now();
      if (result.stopped === "switch") {
        deps.availability.mark(key, now + RETRY_AFTER_MS, "you switched");
      } else if (result.limit) {
        const reset = result.limit.resetsAt ? Math.max(result.limit.resetsAt * 1000, now + 60_000) : now + RETRY_AFTER_MS;
        deps.availability.mark(key, reset, "limit reached");
        this.notice(`${choiceLabel(choice)} reached its limit.`);
      } else {
        const count = (failures.get(key) ?? 0) + 1;
        failures.set(key, count);
        // With no other agent to move to, the same one is tried once more.
        if (count < 2 && usable.length === 1) continue;
        deps.availability.mark(key, now + RETRY_AFTER_MS, count < 2 ? "failed" : "failed twice");
        this.notice(`${choiceLabel(choice)} failed${count < 2 ? "" : " twice"}: ${result.error}.`);
      }
      tried.add(key);
      const next = usable[1];
      if (next) this.notice(`${role} goes on with ${choiceLabel(next)}.`);
    }
  }

  /** What a role is told about a message of the feature's or the project's chat. */
  private where(job: Job): string {
    if (job.thread === undefined || job.from !== "you" || job.discussion) return "";
    const chat = this.chat();
    const root = chat[job.thread];
    const project = this.deps.project.channel === true;
    const to = chat[job.about ?? job.thread]?.to ?? [];
    const named = ownerTargets(job.request).roles;
    const lines = [
      `## Where this was said\nThe ${project ? "project's" : "feature's"} chat, which every role reads. Your reply goes in a thread under the owner's message.`,
      job.about !== job.thread && root ? `The thread started with: "${root.text.slice(0, 300)}"` : "",
      project ? "This chat is about the project and its documents. Write documents only in your own documents folder; if you have none, write none." : "",
    ];
    if (!job.look) lines.push("The message is for you: answer it.");
    else {
      lines.push(
        named.length
          ? `The owner named ${to.join(", ")}, not you. Add something only if your domain has to.`
          : job.role === LEAD
            ? "Nobody is named. You are the lead role: answer, unless it is clearly another role's task."
            : `Nobody is named. Answer only if it is clearly your role's task; ${LEAD} takes what is not.`,
        ...(named.length ? [] : [ownership(job.role, job.about !== job.thread)]),
        "If it is not your task, do no work: call team_react with `eyes`, then reply with only `not related`. Without that tool, reply with only `not related`.",
      );
    }
    return lines.filter(Boolean).join("\n");
  }

  /** Keeps the record another model would continue from. Side effect: writes the role's file. Test: test/team-engine.test.ts */
  private track(job: Job, slot: string, key: string, seen: number, progress: Progress, update: Update): void {
    const { role } = job;
    if ("session" in update) return this.setSession(slot, { key, id: update.session, seen });
    if ("file" in update && !progress.files.includes(update.file)) progress.files = [...progress.files, update.file].slice(-100);
    else if ("command" in update) progress.commands = [...progress.commands, update.command.slice(0, 300)].slice(-50);
    else if ("text" in update && update.text) progress.lastMessage = update.text.slice(-4000);
    else return;
    this.deps.store.write(this.file(`${role}.yaml`), progress);
  }
}
