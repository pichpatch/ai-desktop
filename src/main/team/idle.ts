// One idle timer per role session. The deadline is a timestamp (last activity + 55 minutes), never
// a counter, so a sleeping Mac, a late timer or a restart cannot make it wrong. docs/sessions.md 4.1.

export interface Clock {
  now(): number;
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const realClock: Clock = {
  now: () => Date.now(),
  set: (run, ms) => {
    const handle = setTimeout(run, ms);
    // A timer must not keep the app alive by itself.
    handle.unref?.();
    return handle;
  },
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Compact a session that has been idle this long: Claude keeps its cache for 1 hour. */
export const IDLE_MS = 55 * 60_000;
/** After this long without a request the cache is cold, whatever the timer says. */
export const CACHE_MS = 60 * 60_000;

export interface Fired {
  key: string;
  /** The cache is already cold (the Mac slept through the window), so compacting would not save money. */
  cold: boolean;
}

export class IdleTimers {
  private last = new Map<string, number>();
  private timers = new Map<string, unknown>();
  /** Working, or in a topic: no countdown. */
  private paused = new Set<string>();
  /** Compacted (yellow): the timer is stopped until the next activity. */
  private stopped = new Set<string>();

  constructor(
    private readonly clock: Clock,
    private readonly onFire: (fired: Fired) => void,
    private readonly idleMs = IDLE_MS,
    private readonly cacheMs = CACHE_MS,
  ) {}

  /** Activity: starts the idle time again. Side effect: re-arms the timer. Test: test/team-idle.test.ts */
  touch(key: string): void {
    this.last.set(key, this.clock.now());
    this.paused.delete(key);
    this.stopped.delete(key);
    this.arm(key);
  }

  /** A saved session after a restart: the countdown goes on from its last activity. Test: test/team-idle.test.ts */
  restore(key: string, at: number, stopped = false): void {
    this.last.set(key, at);
    this.paused.delete(key);
    if (stopped) this.stopped.add(key);
    else this.stopped.delete(key);
    this.arm(key);
  }

  /** While a turn or a topic is going on there is no countdown. Test: test/team-idle.test.ts */
  pause(key: string): void {
    this.paused.add(key);
    this.disarm(key);
  }

  /** Compacted: no timer until the next activity. Test: test/team-idle.test.ts */
  stop(key: string): void {
    this.stopped.add(key);
    this.disarm(key);
  }

  /** The session is gone. Test: test/team-idle.test.ts */
  forget(key: string): void {
    this.disarm(key);
    this.last.delete(key);
    this.paused.delete(key);
    this.stopped.delete(key);
  }

  /** When the session was last active, epoch milliseconds. Test: test/team-idle.test.ts */
  lastActivity(key: string): number | undefined {
    return this.last.get(key);
  }

  /** The moment it becomes idle, or undefined while there is no countdown. Test: test/team-idle.test.ts */
  deadline(key: string): number | undefined {
    const at = this.last.get(key);
    return at === undefined || this.paused.has(key) || this.stopped.has(key) ? undefined : at + this.idleMs;
  }

  /** Milliseconds left, never below 0, computed from the clock each time. Test: test/team-idle.test.ts */
  remaining(key: string): number | undefined {
    const deadline = this.deadline(key);
    return deadline === undefined ? undefined : Math.max(0, deadline - this.clock.now());
  }

  /** After the Mac wakes: every deadline is worked out again from its timestamp. Test: test/team-idle.test.ts */
  recheck(): void {
    for (const key of this.last.keys()) this.arm(key);
  }

  private disarm(key: string): void {
    const handle = this.timers.get(key);
    if (handle !== undefined) this.clock.clear(handle);
    this.timers.delete(key);
  }

  private arm(key: string): void {
    this.disarm(key);
    const deadline = this.deadline(key);
    if (deadline === undefined) return;
    this.timers.set(key, this.clock.set(() => this.fire(key), Math.max(0, deadline - this.clock.now())));
  }

  /** A timer fires early or late; the timestamp decides. Test: test/team-idle.test.ts */
  private fire(key: string): void {
    this.timers.delete(key);
    const deadline = this.deadline(key);
    if (deadline === undefined) return;
    if (this.clock.now() < deadline) return this.arm(key);
    // Fires once: nothing is armed again until the next activity.
    this.stopped.add(key);
    this.onFire({ key, cold: this.clock.now() - this.last.get(key)! > this.cacheMs });
  }
}
