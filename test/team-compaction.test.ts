import { describe, expect, it } from "vitest";
import { Compactor, type CompactResult } from "../src/main/team/compaction";
import { FakeClock } from "./fake-clock";

const MIN = 60_000;

function setup(results: (role: string, nth: number) => CompactResult | Promise<CompactResult> = () => ({ ok: true, tokensAfter: 10_000 })) {
  const clock = new FakeClock();
  const alerts: string[] = [];
  const performed: string[] = [];
  const counts: Record<string, number> = {};
  const compactor = new Compactor(
    {
      clock,
      alert: (t) => alerts.push(t),
      changed: () => {},
      perform: async (role) => {
        performed.push(role);
        counts[role] = (counts[role] ?? 0) + 1;
        return results(role, counts[role]);
      },
    },
    {},
  );
  return { clock, alerts, performed, compactor };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("compaction", () => {
  it("compacts a session that was idle for 55 minutes, then turns yellow and stops", async () => {
    const { clock, performed, compactor } = setup();
    compactor.begin("dev");
    compactor.end("dev", 50_000);
    clock.advance(55 * MIN);
    await flush();
    expect(performed).toEqual(["dev"]);
    expect(compactor.reading("dev")?.state).toBe("compacted");
    expect(compactor.reading("dev")?.remainingMs).toBeUndefined();
    clock.advance(500 * MIN);
    await flush();
    expect(performed).toEqual(["dev"]);
  });

  it("shows a countdown only while idle", () => {
    const { clock, compactor } = setup();
    compactor.begin("dev");
    expect(compactor.reading("dev")?.remainingMs).toBeUndefined();
    compactor.end("dev");
    clock.advance(5 * MIN);
    expect(compactor.reading("dev")).toMatchObject({ state: "idle", remainingMs: 50 * MIN });
  });

  it("starts counting again after the next activity", async () => {
    const { clock, performed, compactor } = setup();
    compactor.end("dev", 1000);
    clock.advance(55 * MIN);
    await flush();
    compactor.begin("dev");
    compactor.end("dev", 1000);
    expect(compactor.reading("dev")?.state).toBe("idle");
    clock.advance(55 * MIN);
    await flush();
    expect(performed).toEqual(["dev", "dev"]);
  });

  it("does not count down while working or while a topic fork is open", async () => {
    const { clock, performed, compactor } = setup();
    compactor.end("dev");
    compactor.begin("dev");
    clock.advance(200 * MIN);
    await flush();
    compactor.end("dev");
    compactor.forkOpened("dev");
    clock.advance(200 * MIN);
    await flush();
    expect(performed).toEqual([]);
    compactor.forkClosed("dev");
    expect(compactor.reading("dev")?.remainingMs).toBe(55 * MIN);
  });

  it("compacts after a turn at 60% of the window, never just below it", async () => {
    const { performed, compactor } = setup();
    compactor.setWindow("dev", 100_000);
    compactor.end("dev", 59_999);
    await flush();
    expect(performed).toEqual([]);
    compactor.end("dev", 60_000);
    await flush();
    expect(performed).toEqual(["dev"]);
  });

  it("alerts when it is still at 60% or more after compacting, and does nothing else", async () => {
    const { alerts, performed, compactor } = setup(() => ({ ok: true, tokensAfter: 65_000 }));
    compactor.setWindow("dev", 100_000);
    compactor.end("dev", 90_000);
    await flush();
    expect(performed).toEqual(["dev"]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain("65%");
    expect(compactor.reading("dev")).toMatchObject({ state: "compacted", percent: 65 });
    expect(compactor.reading("dev")?.alert).toContain("65%");
  });

  it("does not alert below 60%", async () => {
    const { alerts, compactor } = setup(() => ({ ok: true, tokensAfter: 59_000 }));
    compactor.setWindow("dev", 100_000);
    compactor.end("dev", 90_000);
    await flush();
    expect(alerts).toEqual([]);
  });

  it("takes one compaction at a time per role", async () => {
    let release = () => {};
    const { performed, compactor } = setup(() => new Promise((r) => (release = () => r({ ok: true }))));
    compactor.end("dev");
    const first = compactor.compact("dev", "button");
    const second = await compactor.compact("dev", "button");
    expect(second).toBe("skipped: it is already compacting");
    release();
    expect(await first).toBe("done");
    expect(performed).toEqual(["dev"]);
  });

  it("does not compact while working or while a fork is open", async () => {
    const { compactor } = setup();
    compactor.begin("dev");
    expect(await compactor.compact("dev", "button")).toBe("skipped: it is working");
    compactor.end("dev");
    compactor.forkOpened("dev");
    expect(await compactor.compact("dev", "button")).toBe("skipped: a topic is open");
  });

  it("lets the button compact a compacted or cold session, but automatic runs only idle ones", async () => {
    const { clock, performed, compactor } = setup();
    compactor.end("dev");
    await compactor.compact("dev", "button");
    expect(await compactor.compact("dev", "idle")).toBe("skipped: it is compacted");
    expect(await compactor.compact("dev", "button")).toBe("done");
    expect(performed).toEqual(["dev", "dev"]);
    compactor.begin("qa");
    compactor.end("qa");
    clock.sleep(120 * MIN);
    compactor.wake();
    clock.advance(0);
    expect(compactor.reading("qa")?.state).toBe("cold");
    expect(performed).toEqual(["dev", "dev"]);
  });

  it("turns gray on failure and does not retry by itself", async () => {
    const { clock, alerts, performed, compactor } = setup(() => ({ ok: false, error: "boom" }));
    compactor.end("dev");
    clock.advance(55 * MIN);
    await flush();
    clock.advance(300 * MIN);
    await flush();
    expect(performed).toEqual(["dev"]);
    expect(compactor.reading("dev")).toMatchObject({ state: "failed", alert: "boom" });
    expect(alerts[0]).toContain("boom");
  });

  it("treats a throwing compaction as a failure", async () => {
    const { compactor } = setup(() => {
      throw new Error("crash");
    });
    compactor.end("dev");
    expect(await compactor.compact("dev", "button")).toBe("failed");
    expect(compactor.reading("dev")?.alert).toBe("crash");
  });

  it("compact all takes only idle sessions, two at a time", async () => {
    let running = 0;
    let most = 0;
    const { compactor } = setup(async () => {
      running++;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return { ok: true };
    });
    for (const role of ["a", "b", "c", "d", "e"]) compactor.end(role);
    compactor.begin("e");
    const total = await compactor.compactAll(["a", "b", "c", "d", "e"]);
    expect(total).toEqual({ done: 4, skipped: 1, failed: 0 });
    expect(most).toBe(2);
  });

  it("a new session forgets its role", async () => {
    const { clock, performed, compactor } = setup();
    compactor.end("dev");
    compactor.forget("dev");
    clock.advance(100 * MIN);
    await flush();
    expect(performed).toEqual([]);
    expect(compactor.reading("dev")).toBeUndefined();
  });

  it("saves the last activity and goes on after a restart", async () => {
    const saved: unknown[] = [];
    const clock = new FakeClock();
    const make = () =>
      new Compactor({ clock, alert: () => {}, changed: () => {}, perform: async () => ({ ok: true }), save: (s) => saved.push(s) });
    const first = make();
    first.end("dev", 5000);
    clock.advance(30 * MIN);
    const snap = first.snapshot();
    expect(snap.dev.stopped).toBe(false);
    const second = make();
    second.restore("dev", snap.dev.at, snap.dev.stopped, snap.dev.tokens);
    expect(second.reading("dev")?.remainingMs).toBe(25 * MIN);
  });
});
