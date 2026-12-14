// The turns the app makes in a role's session by itself: a topic's fork, a message from a topic to a
// main session, and compaction. Also what the team tools do when a role calls them. The queue's own
// role calls stay in engine.ts. docs/sessions.md.
import { existsSync } from "node:fs";
import type { RunSpec, TeamTools, Update } from "./adapters";
import type { TeamBridge } from "./bridge";
import type { CompactResult } from "./compaction";
import { teamLines } from "./mentions";
import { buildPrompt, TEAM_LINES } from "./prompt";
import { choiceKey, choiceLabel } from "./roles";
import type { RunResult } from "./runner";
import type { Outcome, Topic, Topics, TurnResult } from "./topics";

/** A role's saved CLI session. */
export interface SessionRecord {
  key: string;
  id: string;
  seen: number;
  /** The session was compacted since its last turn: the next prompt says what is still open. */
  compacted?: boolean;
  /** Codex counts a session's input from its start; this is the count after its last turn. */
  total?: number;
}

/** What the turns need from the engine. */
export interface TurnContext {
  project: { name: string; brief: string; directory: string };
  sessionDir: string;
  skillsDir: string;
  roleFile(role: string): string;
  choice(role: string): ModelChoice | undefined;
  session(role: string): SessionRecord | undefined;
  setSession(role: string, record: SessionRecord | undefined): void;
  chat(): ChatEntry[];
  ready(cli: AgentCli, choice: ModelChoice): Promise<{ ok: boolean; why: string }>;
  /** A line in the chat. */
  notice(text: string): void;
  unavailable(choice: ModelChoice): { until: number; why: string } | undefined;
  markUnavailable(choice: ModelChoice, why: string, resetsAt?: number): void;
  run(spec: RunSpec, onUpdate: (update: Update) => void): import("./runner").Handle;
  lock<T>(run: () => Promise<T>): Promise<T>;
  topics(): Topics;
  bridge?: TeamBridge;
  team?: { command: string; script: string };
  /** What compaction must keep: the compaction skill, or a default. */
  compactInstruction(): string;
}

/** What a role did with the team tools during one turn. */
export interface TurnState {
  role: string;
  kind: "main" | "fork" | "compact";
  topic?: number;
  asked?: { to: string; question: string; refs: string[] };
  done?: number;
  outcome?: Outcome;
}

export interface Once {
  role: string;
  kind: TurnState["kind"];
  /** The text when the session is fresh or continued; `fresh` builds the longer one. */
  prompt: string | ((fresh: boolean) => string);
  sessionId?: string;
  fork?: boolean;
  slash?: boolean;
  readOnly?: boolean;
  topic?: number;
}

export interface OnceOut extends RunResult {
  state: TurnState;
  total?: number;
  /** Context size after the turn, in tokens, when it is known. */
  contextTokens?: number;
  fresh: boolean;
}

const str = (v: unknown, max = 4000): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** Asks a session for its memory; the instruction alone only says what to keep. */
export const summaryPrompt = (instruction: string): string =>
  `Write your memory of this project for a new session that starts from nothing but this text. ${instruction}\nReply with the memory only.`;

export class Turns {
  /** The fork session of each open topic. */
  private forks = new Map<number, string>();

  constructor(private readonly ctx: TurnContext) {}

  /**
   * The team tools of one run: the connection data for the CLI, the state the role's calls fill,
   * and what to do when the run ends. Side effect: registers a token. Test: test/team-sessions.test.ts
   */
  tools(role: string, kind: TurnState["kind"], topic?: number): { team?: TeamTools; state: TurnState; finish(): void } {
    const state: TurnState = { role, kind, topic };
    const { bridge, team } = this.ctx;
    if (!bridge || !team || kind === "compact") return { state, finish: () => this.open(state) };
    const token = bridge.register({ role, kind: kind === "fork" ? "fork" : "main", topic }, (tool, args) => this.call(state, tool, args));
    return {
      team: { command: team.command, script: team.script, socket: bridge.path, token },
      state,
      finish: () => {
        bridge.release(token);
        this.open(state);
      },
    };
  }

  /** The role asked a question in its turn: the topic starts now that the turn is over. Test: test/team-sessions.test.ts */
  private open(state: TurnState): void {
    if (state.kind !== "main" || !state.asked) return;
    const { to, question, refs } = state.asked;
    state.asked = undefined;
    this.ctx.topics().ask(state.role, to, question, refs);
  }

  /**
   * Runs the `Team:` lines of a reply through the same checks as the team tools, and takes them out
   * of it. `refused` is what the role must be told. Test: test/team-agy.test.ts
   */
  async lines(state: TurnState, reply: string): Promise<{ reply: string; refused: string[] }> {
    const { calls, text } = teamLines(reply);
    const refused: string[] = [];
    for (const { tool, args } of calls) {
      try {
        if (!tool) throw new Error('write one JSON object with a "tool".');
        await this.call(state, tool, args);
      } catch (error) {
        refused.push(`${tool || "Team line"}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { reply: text || `(sent ${calls.map((c) => c.tool || "a Team line").join(", ")})`, refused };
  }

  /** One team tool call. Throws a message the role reads as the tool's error. Test: test/team-sessions.test.ts */
  private async call(state: TurnState, tool: string, args: any): Promise<string> {
    const topics = this.ctx.topics();
    if (tool === "team_ask") {
      if (state.kind === "fork") {
        throw new Error("You are a consultant for this topic and may not ask another role. State an assumption in your outcome note and say who must confirm it.");
      }
      const to = str(args?.to, 40);
      const question = str(args?.question);
      if (!question) throw new Error("Write the question.");
      const refused = topics.mayAsk(state.role, to);
      if (refused) throw new Error(refused);
      if (state.asked) throw new Error("Ask one topic at a time: you already asked in this turn.");
      const open = topics.openFor(state.role).find((t) => t.from === state.role);
      if (open) throw new Error(`Topic ${open.id} with ${open.to} is still open. Call team_done for it first.`);
      const refs = (Array.isArray(args?.refs) ? args.refs : []).map((r: unknown) => str(r, 200)).filter(Boolean).slice(0, 10);
      state.asked = { to, question, refs };
      return `Your question to ${to} is queued. End your turn now and say you are waiting. The app brings you each answer as your next message, tagged with its topic number.`;
    }
    if (tool === "team_done") {
      const topic = topics.get(Number(args?.topic));
      if (state.kind !== "main" || !topic || topic.from !== state.role) throw new Error("That is not a topic you opened.");
      if (state.topic !== topic.id) throw new Error(`Call team_done in the turn where the app brings you an answer of topic ${topic.id}.`);
      if (topic.status !== "open") throw new Error(`Topic ${topic.id} is ${topic.status}.`);
      state.done = topic.id;
      return "Noted. End your turn now; the app asks the other role for the outcome.";
    }
    if (tool === "team_outcome") {
      if (state.kind !== "fork" || Number(args?.topic) !== state.topic) throw new Error("Only the consulted role writes the outcome, for its own topic.");
      const status = args?.status;
      if (status !== "decided" && status !== "rejected" && status !== "needs-user") throw new Error("status must be decided, rejected or needs-user.");
      const decision = str(args?.decision);
      const reason = str(args?.reason);
      if (!decision || !reason) throw new Error("Give the decision and the reason.");
      const overturns = (Array.isArray(args?.overturns) ? args.overturns : [])
        .map(Number)
        .filter((n: number) => Number.isInteger(n) && n !== state.topic && topics.get(n));
      state.outcome = { status, decision, reason, changes: str(args?.changes) || "none", follow_up: str(args?.follow_up) || "none", assumptions: str(args?.assumptions) || "none", overturns };
      return "Outcome recorded. Reply with one short line.";
    }
    throw new Error(`Unknown tool ${tool}.`);
  }

  /**
   * One run of the role's model outside the queue. The caller holds the project folder's lock, so
   * the session it read cannot be replaced meanwhile. Never throws. Side effects: runs a CLI
   * (quota). Test: test/team-sessions.test.ts
   */
  private async once(job: Once): Promise<OnceOut> {
    const { ctx } = this;
    const state: TurnState = { role: job.role, kind: job.kind, topic: job.topic };
    const fail = (error: string, fresh = false): OnceOut => ({ error, state, fresh });
    const choice = ctx.choice(job.role);
    if (!choice) return fail(`${job.role} has no model`);
    const mark = ctx.unavailable(choice);
    if (mark) return fail(`${choiceLabel(choice)} is not available: ${mark.why}`);
    const ready = await ctx.ready(choice.cli, choice);
    if (!ready.ok) return fail(`${choiceLabel(choice)} is ${ready.why}`);
    if (!existsSync(ctx.project.directory)) return fail(`the project folder ${ctx.project.directory} is not there`);

    // Codex has no fork in `exec`: the fork starts a new session from the files.
    const canFork = job.fork && choice.cli === "claude" && job.sessionId !== undefined;
    const sessionId = job.fork && !canFork ? undefined : job.sessionId;
    const fresh = sessionId === undefined;
    const tools = this.tools(job.role, job.kind, job.topic);
    const written = choice.cli === "agy" && job.kind !== "compact";
    const body = typeof job.prompt === "string" ? job.prompt : job.prompt(fresh);
    const prompt = written ? `${body}\n\n${TEAM_LINES}` : body;
    let session = sessionId;
    let total: number | undefined;
    let last = 0;
    const before = job.kind === "main" ? ctx.session(job.role)?.total ?? 0 : 0;
    try {
      const result = await (async () => {
        const handle = ctx.run(
          {
            role: job.role,
            choice,
            prompt,
            sessionId,
            fork: canFork,
            slash: job.slash,
            readOnly: job.readOnly,
            team: tools.team,
            cwd: ctx.project.directory,
            extraDirs: [ctx.sessionDir, ctx.skillsDir],
          },
          (update) => {
            if ("session" in update) session = update.session;
            if ("tokens" in update && update.total) total = last = update.tokens;
          },
        );
        return handle.result;
      })();
      const out: OnceOut = { ...result, state: tools.state, fresh, sessionId: result.sessionId ?? session };
      if (written && out.reply) {
        const read = await this.lines(tools.state, out.reply);
        out.reply = read.reply;
        for (const why of read.refused) ctx.notice(`${job.role}, ${why}`);
      }
      if (total !== undefined) {
        out.total = total;
        // Codex's count grows by the whole context each turn, so the growth is the context's size.
        out.contextTokens = Math.max(0, last - (fresh ? 0 : before));
      }
      if (result.context !== undefined) out.contextTokens = result.context;
      if (result.limit) {
        ctx.markUnavailable(choice, "limit reached", result.limit.resetsAt);
        out.error = "limit reached";
      }
      return out;
    } finally {
      tools.finish();
    }
  }

  /** The longer prompt a fresh session gets: role file, project, conversation. Test: test/team-sessions.test.ts */
  private fresh(role: string, request: string): string {
    const { ctx } = this;
    return buildPrompt({ role, project: ctx.project, sessionDir: ctx.sessionDir, roleFile: ctx.roleFile(role), chat: ctx.chat(), from: "app", request });
  }

  /** What a compacted session is told it still has open. Test: test/team-sessions.test.ts */
  openLine(role: string): string {
    const topics = this.ctx.topics();
    const open = topics.openFor(role).map((t) => `topic ${t.id} between ${t.from} and ${t.to} (${t.status})`);
    const assumptions = topics.assumptions(role).map((a) => `assumption from topic ${a.topic}: ${a.text}`);
    const all = [...open, ...assumptions];
    return all.length ? `After compaction, still open for you: ${all.join("; ")}.` : "";
  }

  /**
   * A message of a topic to a role's main session. The requester answers with a reply, or by
   * calling team_done. Test: test/team-sessions.test.ts
   */
  main(role: string, message: string, topic: Topic): Promise<TurnResult & { done?: boolean; contextTokens?: number }> {
    return this.ctx.lock(() => this.mainLocked(role, message, topic));
  }

  /** The turn itself, under the lock. Test: test/team-sessions.test.ts */
  private async mainLocked(role: string, message: string, topic: Topic): Promise<TurnResult & { done?: boolean; contextTokens?: number }> {
    const { ctx } = this;
    const record = ctx.session(role);
    const choice = ctx.choice(role);
    const resume = record && choice && record.key === choiceKey(choice) ? record : undefined;
    const note = resume?.compacted ? this.openLine(role) : "";
    const text = `Topic ${topic.id}: ${message}${role === topic.from && topic.status === "open" ? `\n\n(When you have what you need, call team_done with topic ${topic.id}. Otherwise reply with your next message.)` : ""}`;
    const out = await this.once({
      role,
      kind: "main",
      sessionId: resume?.id,
      topic: topic.id,
      prompt: (fresh) => (fresh ? this.fresh(role, text) : [note, text].filter(Boolean).join("\n\n")),
    });
    if (out.sessionId && choice) {
      ctx.setSession(role, { key: choiceKey(choice), id: out.sessionId, seen: out.fresh ? ctx.chat().length : resume!.seen, total: out.total ?? resume?.total });
    }
    if (out.error) return { error: out.error };
    return { reply: out.reply ?? "", done: out.state.done === topic.id, contextTokens: out.contextTokens };
  }

  /** One turn of a topic's fork of the target role. Test: test/team-sessions.test.ts */
  fork(topic: Topic, message: string): Promise<TurnResult & { outcome?: Outcome }> {
    return this.ctx.lock(() => this.forkLocked(topic, message));
  }

  /** The turn itself, under the lock. Test: test/team-sessions.test.ts */
  private async forkLocked(topic: Topic, message: string): Promise<TurnResult & { outcome?: Outcome }> {
    const { ctx } = this;
    const role = topic.to;
    const own = this.forks.get(topic.id);
    const main = ctx.session(role);
    const choice = ctx.choice(role);
    const header =
      `You are \`${role}\`, consulted on topic ${topic.id} by ${topic.from}. You are a consultant for this topic: answer from your role's domain, ` +
      "you may read files and search, but you change nothing and you do not ask other roles (state an assumption instead). " +
      "Reply with your answer or one counter-question; the app delivers it. When the app says the topic is finished, call team_outcome.";
    const text = own ? message : `${header}\n\n${message}`;
    if (!this.opened.has(topic.id)) {
      this.opened.set(topic.id, role);
      this.onForkOpen?.(role);
    }
    const out = await this.once({
      role,
      kind: "fork",
      topic: topic.id,
      readOnly: true,
      fork: !own,
      sessionId: own ?? (main && choice && main.key === choiceKey(choice) ? main.id : undefined),
      prompt: (fresh) => (fresh ? this.fresh(role, text) : text),
    });
    if (out.error) return { error: out.error };
    if (!own && out.sessionId) this.forks.set(topic.id, out.sessionId);
    return { reply: out.reply ?? "", outcome: out.state.outcome };
  }

  /** A topic's fork exists from its first turn; the idle timer of the main session waits meanwhile. */
  onForkOpen: ((role: string) => void) | undefined;
  onForkClose: ((role: string) => void) | undefined;
  private opened = new Map<number, string>();

  /** The fork is deleted: forgotten here (the CLI keeps its own transcript file). Test: test/team-sessions.test.ts */
  endFork(topic: Topic): void {
    this.forks.delete(topic.id);
    const role = this.opened.get(topic.id);
    if (role === undefined) return;
    this.opened.delete(topic.id);
    this.onForkClose?.(role);
  }

  /** Compacts a role's main session. Claude does it itself; Codex has no `/compact` in `exec`, so the role writes its own summary and a new session starts from it. Test: test/team-sessions.test.ts */
  compact(role: string): Promise<CompactResult> {
    return this.ctx.lock(() => this.compactLocked(role));
  }

  /** The compaction itself: Codex needs two runs, with nothing in between. Test: test/team-sessions.test.ts */
  private async compactLocked(role: string): Promise<CompactResult> {
    const { ctx } = this;
    const record = ctx.session(role);
    const choice = ctx.choice(role);
    if (!record || !choice || record.key !== choiceKey(choice)) return { ok: false, error: "it has no session to compact" };
    const instruction = ctx.compactInstruction();
    if (choice.cli === "claude") {
      const out = await this.once({ role, kind: "compact", sessionId: record.id, slash: true, prompt: `/compact ${instruction}` });
      if (!out.compacted) return { ok: false, error: out.error ?? "Claude did not compact the session" };
      ctx.setSession(role, { ...record, id: out.sessionId ?? record.id, compacted: true });
      return { ok: true, tokensAfter: out.compacted.post };
    }
    const summary = await this.once({
      role,
      kind: "compact",
      sessionId: record.id,
      prompt: summaryPrompt(instruction),
    });
    if (summary.error || !summary.reply) return { ok: false, error: summary.error ?? "it wrote no summary" };
    const seeded = await this.once({
      role,
      kind: "compact",
      prompt: this.fresh(role, `## Your memory from before\n\n${summary.reply}\n\nReply with the single word: ok`),
    });
    if (seeded.error || !seeded.sessionId) return { ok: false, error: seeded.error ?? "the new session did not start" };
    ctx.setSession(role, { key: record.key, id: seeded.sessionId, seen: ctx.chat().length, compacted: true, total: seeded.total });
    return { ok: true, tokensAfter: seeded.contextTokens };
  }
}
