// When a role's session is compacted: the idle timer, the 60% rule, the alert at 60%, and the
// lock that lets only one compaction run per session. It runs no CLI itself: `perform` does.
// docs/sessions.md section 4.
import { type Clock, IdleTimers } from "./idle";

/** idle: green with a countdown; working: red; compacting: red; compacted: yellow; cold: green, no countdown; failed: gray. */
export type SessionState = "idle" | "working" | "compacting" | "compacted" | "cold" | "failed";

export type Why = "button" | "idle" | "limit";

export interface CompactResult {
  ok: boolean;
  /** The context size after it, in tokens, when the CLI says. */
  tokensAfter?: number;
  error?: string;
}

export interface Reading {
  state: SessionState;
  /** Milliseconds to the idle compaction; only in `idle`. */
  remainingMs?: number;
  /** When it becomes idle, epoch milliseconds: the window counts down from this, not from a number. */
  deadlineAt?: number;
  /** Context used, percent of the model's window, when known. */
  percent?: number;
  /** A topic fork of this role is open, so it cannot be compacted. */
  forked?: boolean;
  /** Why it needs attention: still large after compacting, or the error. */
  alert?: string;
}

interface Entry {
  state: SessionState;
  tokens?: number;
  window: number;
  forks: number;
  alert?: string;
}

/** What is kept of one session for a restart. */
export interface Saved {
  at: number;
  stopped: boolean;
  tokens?: number;
  window?: number;
  failed?: boolean;
}

export interface CompactorDeps {
  clock: Clock;
  /** Compacts one role's session. Side effect: runs the CLI. */
  perform(role: string): Promise<CompactResult>;
  /** A line for you; the app also notifies when it is not in front. */
  alert(text: string): void;
  changed(): void;
  /** The activity times, so a restart goes on counting. */
  save?(activity: Record<string, Saved>): void;
}

export interface CompactorOptions {
  idleMs?: number;
  cacheMs?: number;
  /** Compact after a turn when the context reaches this percent. */
  autoPercent?: number;
  /** Alert when it is still this full after compacting. */
  alertPercent?: number;
  /** At most this many compactions at once in `compactAll`. */
  concurrency?: number;
}

export class Compactor {
  private entries = new Map<string, Entry>();
  private readonly timers: IdleTimers;
  private readonly autoPercent: number;
  private readonly alertPercent: number;
  private readonly concurrency: number;

  constructor(
    private readonly deps: CompactorDeps,
    options: CompactorOptions = {},
  ) {
    this.autoPercent = options.autoPercent ?? 60;
    this.alertPercent = options.alertPercent ?? 60;
    this.concurrency = options.concurrency ?? 2;
    this.timers = new IdleTimers(deps.clock, ({ key, cold }) => this.fired(key, cold), options.idleMs, options.cacheMs);
  }

  private entry(role: string): Entry {
    let found = this.entries.get(role);
    if (!found) this.entries.set(role, (found = { state: "idle", window: 200_000, forks: 0 }));
    return found;
  }

  /** Saved activity of a role after a restart. Test: test/team-compaction.test.ts */
  restore(role: string, at: number, stopped: boolean, tokens?: number, window?: number, failed?: boolean): void {
    const e = this.entry(role);
    e.tokens = tokens;
    if (window) e.window = window;
    // A failed one stays failed: arming its timer would retry by itself.
    e.state = failed ? "failed" : stopped ? "compacted" : "idle";
    this.timers.restore(role, at, stopped || !!failed);
  }

  /** The model's window for a role, in tokens. Test: test/team-compaction.test.ts */
  setWindow(role: string, tokens: number): void {
    this.entry(role).window = tokens;
  }

  /** A turn of the session starts: no countdown while it works. Test: test/team-compaction.test.ts */
  begin(role: string): void {
    const e = this.entry(role);
    if (e.state === "compacting") return;
    e.state = "working";
    e.alert = undefined;
    this.timers.pause(role);
    this.deps.changed();
  }

  /**
   * A turn ended (it also counts as activity): the countdown starts, and the 60% rule is checked,
   * never mid-turn. Side effect: may start a compaction. Test: test/team-compaction.test.ts
   */
  end(role: string, tokens?: number): void {
    const e = this.entry(role);
    if (e.state === "compacting") return;
    e.state = "idle";
    if (tokens !== undefined) e.tokens = tokens;
    this.timers.touch(role);
    if (e.forks > 0) this.timers.pause(role);
    this.persist();
    this.deps.changed();
    // Not at once: the engine still records this turn's session, and the compaction needs it.
    if (e.forks === 0 && (e.tokens ?? 0) * 100 >= this.autoPercent * e.window) setTimeout(() => void this.compact(role, "limit"), 0).unref?.();
  }

  /** A topic fork of this role opened: the countdown waits, and nothing compacts. Test: test/team-compaction.test.ts */
  forkOpened(role: string): void {
    this.entry(role).forks++;
    this.timers.pause(role);
    this.deps.changed();
  }

  /** The fork is gone; what merged into the session is activity. Test: test/team-compaction.test.ts */
  forkClosed(role: string): void {
    const e = this.entry(role);
    e.forks = Math.max(0, e.forks - 1);
    if (e.forks === 0 && e.state !== "working" && e.state !== "compacting") this.timers.touch(role);
    this.deps.changed();
  }

  /** Whether this role may be compacted now; why not otherwise. Test: test/team-compaction.test.ts */
  blocker(role: string, why: Why): string {
    const e = this.entry(role);
    if (e.state === "compacting") return "it is already compacting";
    if (e.state === "working") return "it is working";
    if (e.forks > 0) return "a topic is open";
    // Automatic runs wait for real idle time; the button works on a compacted or cold session too.
    if (why !== "button" && e.state !== "idle") return `it is ${e.state}`;
    return "";
  }

  /**
   * Compacts one role's session, one at a time per role. Never throws. Side effects: runs the CLI
   * through `perform`; writes the alert. Test: test/team-compaction.test.ts
   */
  async compact(role: string, why: Why): Promise<"done" | "failed" | `skipped: ${string}`> {
    const blocked = this.blocker(role, why);
    if (blocked) return `skipped: ${blocked}`;
    const e = this.entry(role);
    e.state = "compacting";
    e.alert = undefined;
    this.timers.pause(role);
    this.deps.changed();
    let result: CompactResult;
    try {
      result = await this.deps.perform(role);
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (!result.ok) {
      // No automatic retry: a loop on a failing compaction would burn quota.
      e.state = "failed";
      e.alert = result.error ?? "compaction failed";
      this.timers.stop(role);
      this.deps.alert(`${role}: compaction failed: ${e.alert}`);
    } else {
      e.state = "compacted";
      if (result.tokensAfter !== undefined) e.tokens = result.tokensAfter;
      this.timers.stop(role);
      const percent = this.percent(role);
      if (percent !== undefined && percent >= this.alertPercent) {
        e.alert = `still at ${percent}% of its window after compacting`;
        this.deps.alert(`${role}: ${e.alert}. Compact again, or start it new.`);
      }
    }
    this.persist();
    this.deps.changed();
    return result.ok ? "done" : "failed";
  }

  /**
   * The compact-all button: every role that may be compacted, two at a time. Test:
   * test/team-compaction.test.ts
   */
  async compactAll(roles: string[]): Promise<{ done: number; skipped: number; failed: number }> {
    const total = { done: 0, skipped: 0, failed: 0 };
    const queue = roles.filter((role) => this.entries.has(role));
    const worker = async () => {
      for (let role = queue.shift(); role !== undefined; role = queue.shift()) {
        // Idle only: a compacted or cold session is left alone by "compact all".
        const outcome = this.entry(role).state === "idle" ? await this.compact(role, "button") : "skipped: not idle";
        if (outcome === "done") total.done++;
        else if (outcome === "failed") total.failed++;
        else total.skipped++;
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, queue.length) }, worker));
    return total;
  }

  /** The session is gone (a new one starts). Test: test/team-compaction.test.ts */
  forget(role: string): void {
    this.timers.forget(role);
    this.entries.delete(role);
    this.persist();
    this.deps.changed();
  }

  /** After the Mac wakes. Test: test/team-compaction.test.ts */
  wake(): void {
    this.timers.recheck();
  }

  /** Context used as a percent of the window. Test: test/team-compaction.test.ts */
  percent(role: string): number | undefined {
    const e = this.entries.get(role);
    return e?.tokens === undefined ? undefined : Math.round((e.tokens / e.window) * 100);
  }

  /** What the window shows for one role. Test: test/team-compaction.test.ts */
  reading(role: string): Reading | undefined {
    const e = this.entries.get(role);
    if (!e) return undefined;
    const remainingMs = e.state === "idle" ? this.timers.remaining(role) : undefined;
    const deadlineAt = e.state === "idle" ? this.timers.deadline(role) : undefined;
    return {
      state: e.state,
      ...(remainingMs === undefined ? {} : { remainingMs }),
      ...(deadlineAt === undefined ? {} : { deadlineAt }),
      percent: this.percent(role),
      ...(e.forks > 0 ? { forked: true } : {}),
      alert: e.alert,
    };
  }

  /** What to keep for a restart: last activity, whether it was compacted. Test: test/team-compaction.test.ts */
  snapshot(): Record<string, Saved> {
    const out: Record<string, Saved> = {};
    for (const [role, e] of this.entries) {
      const at = this.timers.lastActivity(role);
      if (at !== undefined) out[role] = { at, stopped: e.state === "compacted", tokens: e.tokens, window: e.window, ...(e.state === "failed" ? { failed: true } : {}) };
    }
    return out;
  }

  private persist(): void {
    this.deps.save?.(this.snapshot());
  }

  /** The idle timer fired. Test: test/team-compaction.test.ts */
  private fired(role: string, cold: boolean): void {
    const e = this.entry(role);
    if (cold) {
      // The Mac slept past the cache time: compacting would read the whole context at full price.
      e.state = "cold";
      this.deps.changed();
      return;
    }
    void this.compact(role, "idle");
  }
}
