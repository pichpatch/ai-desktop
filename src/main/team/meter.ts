// What the window shows about runs as they happen: the text so far, and the tokens each role has
// used in a session (usage.yaml). Every run of a session goes through track(), whoever asked.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { RunSpec, Update } from "./adapters";
import { choiceLabel } from "./roles";
import type { Handle } from "./runner";
import type { Store } from "./store";

// The window is told at most this often while text arrives.
const PUSH_MS = 100;
// A longer reply in progress shows its end only; the finished message is whole.
const LIVE_MAX = 40_000;

interface Saved {
  roles: Record<string, TokenUse>;
  /** The whole count of a CLI session so far, for the CLIs that count from the session's start. */
  totals: Record<string, TokenUse>;
}

export class Meter {
  private readonly live = new Map<number, { dir: string; run: LiveRun }>();
  private next = 1;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** `text` is called when a reply in progress grew; `changed` when a run starts or ends. */
  constructor(
    private readonly store: Store,
    private readonly text: () => void = () => {},
    private readonly changed: () => void = () => {},
  ) {}

  /** Starts a run of a session through `start` and follows it. Test: test/team-meter.test.ts */
  track(dir: string, spec: RunSpec, onUpdate: (update: Update) => void, start: (onUpdate: (update: Update) => void) => Handle): Handle {
    const id = this.next++;
    const run: LiveRun = { id, role: spec.role, model: choiceLabel(spec.choice), text: "", startedAt: Date.now(), thread: spec.thread, dm: spec.dm };
    let session = spec.sessionId;
    let used: TokenUse | undefined;
    let total = false;
    this.live.set(id, { dir, run });
    this.changed();
    const handle = start((update) => {
      if ("session" in update) session = update.session;
      if ("tokens" in update) {
        total = !!update.total;
        const before = total ? undefined : used;
        used = { read: (before?.read ?? 0) + (update.read ?? 0), write: (before?.write ?? 0) + (update.write ?? 0) };
      }
      const shown = "live" in update ? update.live : "text" in update && update.text ? (update.replace ? update.text : run.text + update.text) : undefined;
      if (shown !== undefined) {
        run.text = shown.slice(-LIVE_MAX);
        this.push();
      }
      onUpdate(update);
    });
    const result = handle.result.then((ran) => {
      this.live.delete(id);
      const usage = used && this.count(dir, spec, session, used, total);
      this.changed();
      return usage ? { ...ran, usage } : ran;
    });
    return { result, stop: (why) => handle.stop(why) };
  }

  /** The runs of a session that have not ended. Test: test/team-meter.test.ts */
  running(dir: string): LiveRun[] {
    return [...this.live.values()].filter((entry) => entry.dir === dir).map((entry) => entry.run);
  }

  /** The tokens each role has used in a session. Test: test/team-meter.test.ts */
  usage(dir: string): Record<string, TokenUse> {
    return this.saved(dir).roles;
  }

  /** Agents can edit the file, so only numbers are kept; a damaged file starts again. */
  private saved(dir: string): Saved {
    let data: Partial<Saved> = {};
    try {
      data = this.store.read<Partial<Saved>>(join(dir, "usage.yaml"), {});
    } catch {
      // Counts are a help only.
    }
    const sound = (map: unknown) =>
      Object.fromEntries(Object.entries((map ?? {}) as Record<string, TokenUse>).filter(([, v]) => Number.isFinite(v?.read) && Number.isFinite(v?.write)));
    return { roles: sound(data.roles), totals: sound(data.totals) };
  }

  /**
   * Adds a run's tokens to its role and returns what this run used. A count of the whole session
   * gives the growth since the last one; a resumed session with no earlier count only starts it.
   * Side effect: writes usage.yaml.
   */
  private count(dir: string, spec: RunSpec, session: string | undefined, used: TokenUse, total: boolean): TokenUse | undefined {
    if (!existsSync(dir)) return undefined;
    const saved = this.saved(dir);
    let mine: TokenUse | undefined = used;
    if (total) {
      if (!session) return undefined;
      const before = saved.totals[session];
      if (before) mine = { read: Math.max(0, used.read - before.read), write: Math.max(0, used.write - before.write) };
      else if (spec.sessionId && !spec.fork) mine = undefined;
      saved.totals[session] = used;
    }
    if (mine) {
      const sum = saved.roles[spec.role];
      saved.roles[spec.role] = { read: (sum?.read ?? 0) + mine.read, write: (sum?.write ?? 0) + mine.write };
    }
    try {
      this.store.write(join(dir, "usage.yaml"), saved);
    } catch {
      // The run's result matters more than its count.
    }
    return mine;
  }

  /** Tells the window soon, once for many pieces. */
  private push(): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.text();
    }, PUSH_MS);
  }
}
