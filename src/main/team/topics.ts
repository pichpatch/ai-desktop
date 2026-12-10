// Asking between roles: a topic is a conversation between a requester and a fork of the target's
// main session, relayed by the app. It ends when the requester says done; the fork then writes an
// outcome note that is merged into both main sessions. It runs no CLI itself: the host does.
// docs/sessions.md section 2.
import { isRole } from "./roles";

export const MAX_EXCHANGES = 5;
export const TOPIC_IDLE_MS = 55 * 60_000;

export type TopicStatus = "open" | "closing" | "decided" | "rejected" | "needs-user" | "timeout" | "failed";

export interface Outcome {
  status: "decided" | "rejected" | "needs-user";
  decision: string;
  reason: string;
  /** What the target's main session must write, as `file#section`; "none" when nothing. */
  changes: string;
  follow_up: string;
  assumptions: string;
  /** Earlier topics this decision replaces: their requesters are told. */
  overturns: number[];
}

export interface LogLine {
  from: string;
  text: string;
  at: number;
}

export interface Topic {
  id: number;
  from: string;
  to: string;
  question: string;
  refs: string[];
  status: TopicStatus;
  exchanges: number;
  startedAt: number;
  lastAt: number;
  log: LogLine[];
  outcome?: Outcome;
  /** Why it ended badly, when it did. */
  why?: string;
}

export interface TurnResult {
  reply?: string;
  error?: string;
}

export interface TopicHost {
  /** One turn of the topic's fork of `topic.to` (made on the first call). */
  fork(topic: Topic, message: string): Promise<TurnResult & { outcome?: Outcome }>;
  /** One turn of a role's main session. `done` when the requester called `team_done` in it. */
  main(role: string, message: string, topic: Topic): Promise<TurnResult & { done?: boolean }>;
  /** Deletes the topic's fork. */
  endFork(topic: Topic): void;
  /** Shows what a role answered to an outcome or your decision. */
  report?(role: string, text: string): void;
  /** Tells you, in the chat and as a notification. */
  alert(text: string): void;
  now(): number;
  /** Saves every topic and writes this one's discussion log. */
  save(topics: Topic[], changed: Topic): void;
}

/** The note as it is sent to both main sessions. Test: test/team-topics.test.ts */
export function noteText(topic: Topic, o: Outcome): string {
  return [
    `Outcome of topic ${topic.id} between ${topic.from} and ${topic.to}: ${o.status}`,
    `decision: ${o.decision}`,
    `reason: ${o.reason}`,
    `changes: ${o.changes || "none"}`,
    `follow_up: ${o.follow_up || "none"}`,
    `assumptions: ${o.assumptions || "none"}`,
  ].join("\n");
}

export class Topics {
  private topics: Topic[];
  private next: number;
  private chain: Promise<unknown> = Promise.resolve();
  /** Topics whose fork is open (waiting for your decision). */
  private forks = new Set<number>();

  /** Side effect: a topic that was running when the app quit ends as failed. Test: test/team-topics.test.ts */
  constructor(
    private readonly host: TopicHost,
    saved: Topic[] = [],
  ) {
    this.topics = saved;
    for (const t of this.topics) {
      if (t.status === "open" || t.status === "closing") {
        t.status = "failed";
        t.why = "The app quit while it was running. Ask again.";
      }
    }
    this.next = Math.max(0, ...this.topics.map((t) => t.id)) + 1;
  }

  /** Whether `from` may ask `to`; why not otherwise. Test: test/team-topics.test.ts */
  mayAsk(from: string, to: string): string {
    if (!isRole(to)) return `There is no role named ${to}.`;
    if (from === to) return "A role cannot ask itself.";
    if (to === "devops") return "Only the owner calls devops.";
    if (to === "pm") return "Ask the owner's pm through your report, not as a topic.";
    return "";
  }

  list(): Topic[] {
    return this.topics;
  }

  get(id: number): Topic | undefined {
    return this.topics.find((t) => t.id === id);
  }

  /** Topics still going, for what a role is told after a compaction. Test: test/team-topics.test.ts */
  openFor(role: string): Topic[] {
    return this.topics.filter((t) => (t.from === role || t.to === role) && ["open", "closing", "needs-user"].includes(t.status));
  }

  /** The assumptions of finished topics that someone must still confirm, for one role when named. Test: test/team-topics.test.ts */
  assumptions(role?: string): { topic: number; text: string }[] {
    return this.topics
      .filter((t) => !role || t.from === role || t.to === role)
      .filter((t) => t.outcome && t.outcome.assumptions && !/^none$/i.test(t.outcome.assumptions.trim()))
      .map((t) => ({ topic: t.id, text: t.outcome!.assumptions }));
  }

  /** Starts a topic and runs it after the topics before it. Test: test/team-topics.test.ts */
  ask(from: string, to: string, question: string, refs: string[] = []): Topic {
    const now = this.host.now();
    const topic: Topic = { id: this.next++, from, to, question, refs, status: "open", exchanges: 0, startedAt: now, lastAt: now, log: [] };
    this.topics.push(topic);
    this.touch(topic, from, question);
    this.chain = this.chain.then(() => this.run(topic)).catch(() => {});
    return topic;
  }

  /** Resolves when every started topic has ended or waits for you. Test: test/team-topics.test.ts */
  settled(): Promise<unknown> {
    return this.chain;
  }

  private touch(topic: Topic, from: string, text: string): void {
    topic.lastAt = this.host.now();
    topic.log.push({ from, text, at: topic.lastAt });
    this.host.save(this.topics, topic);
  }

  private fail(topic: Topic, why: string): void {
    topic.status = "failed";
    topic.why = why;
    this.host.endFork(topic);
    this.forks.delete(topic.id);
    this.host.save(this.topics, topic);
    this.host.alert(`Topic ${topic.id} (${topic.from} → ${topic.to}) failed: ${why}`);
  }

  /** What a role said after an outcome: logged and shown. Test: test/team-topics.test.ts */
  private answered(topic: Topic, role: string, reply: string | undefined): void {
    if (!reply) return;
    this.touch(topic, role, reply);
    this.host.report?.(role, reply);
  }

  /** The relay. Never throws. Side effects: turns through the host. Test: test/team-topics.test.ts */
  private async run(topic: Topic): Promise<void> {
    try {
      let message = `[${topic.from}] ${topic.question}${topic.refs.length ? `\nRefs: ${topic.refs.join(", ")}` : ""}`;
      for (;;) {
        // The sweep can close a topic while it waits its turn or while a role is answering.
        if (topic.status !== "open") return this.host.endFork(topic);
        if (topic.exchanges >= MAX_EXCHANGES) return this.escalate(topic);
        const fork = await this.host.fork(topic, message);
        if (topic.status !== "open") return this.host.endFork(topic);
        if (fork.error || fork.reply === undefined) return this.fail(topic, fork.error ?? "the fork gave no reply");
        topic.exchanges++;
        this.touch(topic, topic.to, fork.reply);
        const back = await this.host.main(topic.from, `[${topic.to}] ${fork.reply}`, topic);
        if (topic.status !== "open") return this.host.endFork(topic);
        if (back.error) return this.fail(topic, back.error);
        this.touch(topic, topic.from, back.reply || (back.done ? "(done)" : ""));
        if (back.done) break;
        message = `[${topic.from}] ${back.reply ?? ""}`;
      }
      await this.close(topic);
    } catch (error) {
      this.fail(topic, error instanceof Error ? error.message : String(error));
    }
  }

  /** Five exchanges and no end: you decide. Test: test/team-topics.test.ts */
  private escalate(topic: Topic): void {
    topic.status = "needs-user";
    this.forks.add(topic.id);
    this.host.save(this.topics, topic);
    this.host.alert(
      `Topic ${topic.id} between ${topic.from} and ${topic.to} did not finish in ${MAX_EXCHANGES} exchanges: ${topic.question.slice(0, 160)}. Please decide.`,
    );
  }

  /** The fork writes the note; the note goes to both sessions. Test: test/team-topics.test.ts */
  private async close(topic: Topic): Promise<void> {
    topic.status = "closing";
    const since = this.topics.filter((t) => t.id !== topic.id && t.to === topic.to && t.outcome && t.lastAt >= topic.startedAt);
    const earlier = since.length
      ? `\nThese topics with you were decided while this one ran; your note must not contradict them, or must list them in overturns:\n${since
          .map((t) => `- topic ${t.id}: ${t.outcome!.decision}`)
          .join("\n")}`
      : "";
    const closed = await this.host.fork(topic, `[${topic.from}] This topic is finished. Call team_outcome now with the decision.${earlier}`);
    if (closed.error) return this.fail(topic, closed.error);
    const outcome: Outcome = closed.outcome ?? {
      status: "needs-user",
      decision: "No outcome note was written.",
      reason: "The fork did not call team_outcome.",
      changes: "none",
      follow_up: "The owner decides.",
      assumptions: "none",
      overturns: [],
    };
    topic.outcome = outcome;
    await this.merge(topic, outcome);
  }

  /** Both main sessions get the note, the target first so it records the decision. Test: test/team-topics.test.ts */
  private async merge(topic: Topic, outcome: Outcome): Promise<void> {
    const note = noteText(topic, outcome);
    const to = await this.host.main(topic.to, `[app] ${note}\nRecord this decision where it belongs (your Issue section or documents).`, topic);
    if (to.error) return this.fail(topic, to.error);
    this.answered(topic, topic.to, to.reply);
    const from = await this.host.main(topic.from, `[${topic.to}] ${note}`, topic);
    if (from.error) return this.fail(topic, from.error);
    this.answered(topic, topic.from, from.reply);
    // A decision that replaces an earlier one: that topic's requester is told, by the tag it had.
    for (const id of outcome.overturns) {
      const earlier = this.get(id);
      if (!earlier || earlier.id === topic.id) continue;
      const told = await this.host.main(earlier.from, `[${topic.to}] An earlier decision changed.\n${note}\nIt replaces topic ${id}; adjust your work.`, topic);
      if (told.error) this.host.alert(`Could not tell ${earlier.from} that topic ${id} was overturned: ${told.error}`);
    }
    this.host.endFork(topic);
    this.forks.delete(topic.id);
    topic.status = outcome.status === "needs-user" ? "needs-user" : outcome.status;
    this.touch(topic, "app", `Merged: ${outcome.status}`);
    if (outcome.status === "needs-user") this.host.alert(`Topic ${topic.id} (${topic.from} → ${topic.to}) needs you: ${outcome.decision}`);
  }

  /** Your decision on a topic that did not finish: both roles are told, the fork is deleted. Test: test/team-topics.test.ts */
  async decide(id: number, text: string): Promise<void> {
    const topic = this.get(id);
    if (!topic || topic.status !== "needs-user") throw new Error(`Topic ${id} is not waiting for you`);
    this.touch(topic, "you", text);
    const message = `[user] Decision on topic ${id}: ${text}`;
    for (const role of [topic.to, topic.from]) {
      const sent = await this.host.main(role, message, topic);
      if (sent.error) this.host.alert(`Could not tell ${role} your decision on topic ${id}: ${sent.error}`);
      else this.answered(topic, role, sent.reply);
    }
    this.host.endFork(topic);
    this.forks.delete(id);
    topic.status = "decided";
    topic.outcome = { status: "decided", decision: text, reason: "decided by the owner", changes: "none", follow_up: "none", assumptions: "none", overturns: [] };
    this.touch(topic, "app", "Decided by you");
  }

  /** Closes topics that have had no message for 55 minutes, with an alert. Test: test/team-topics.test.ts */
  sweep(): void {
    const now = this.host.now();
    for (const topic of this.topics) {
      if (topic.status !== "open" || now - topic.lastAt < TOPIC_IDLE_MS) continue;
      topic.status = "timeout";
      this.host.endFork(topic);
      this.host.save(this.topics, topic);
      this.host.alert(`Topic ${topic.id} (${topic.from} → ${topic.to}) had no message for 55 minutes and was closed.`);
    }
  }
}
