import { describe, expect, it } from "vitest";
import { IdleTimers, type Fired } from "../src/main/team/idle";
import { FakeClock } from "./fake-clock";

const MIN = 60_000;

function setup() {
  const clock = new FakeClock();
  const fired: Fired[] = [];
  const timers = new IdleTimers(clock, (f) => fired.push(f));
  return { clock, fired, timers };
}

describe("idle timer", () => {
  it("fires once, 55 minutes after the last activity", () => {
    const { clock, fired, timers } = setup();
    timers.touch("dev");
    clock.advance(54 * MIN);
    expect(fired).toEqual([]);
    clock.advance(1 * MIN);
    expect(fired).toEqual([{ key: "dev", cold: false }]);
    clock.advance(200 * MIN);
    expect(fired).toHaveLength(1);
  });

  it("starts the time again on every activity", () => {
    const { clock, fired, timers } = setup();
    timers.touch("dev");
    clock.advance(50 * MIN);
    timers.touch("dev");
    clock.advance(50 * MIN);
    expect(fired).toEqual([]);
    clock.advance(5 * MIN);
    expect(fired).toHaveLength(1);
  });

  it("has no countdown while paused, and starts one again on touch", () => {
    const { clock, fired, timers } = setup();
    timers.touch("dev");
    timers.pause("dev");
    expect(timers.remaining("dev")).toBeUndefined();
    clock.advance(300 * MIN);
    expect(fired).toEqual([]);
    timers.touch("dev");
    expect(timers.remaining("dev")).toBe(55 * MIN);
  });

  it("works out the remaining time from the clock", () => {
    const { clock, timers } = setup();
    timers.touch("dev");
    clock.advance(10 * MIN + 30_000);
    expect(timers.remaining("dev")).toBe(44 * MIN + 30_000);
  });

  it("stops after stop() until the next touch", () => {
    const { clock, fired, timers } = setup();
    timers.touch("dev");
    timers.stop("dev");
    clock.advance(100 * MIN);
    expect(fired).toEqual([]);
    expect(clock.pending).toBe(0);
    timers.touch("dev");
    expect(clock.pending).toBe(1);
  });

  it("keeps each session's deadline apart", () => {
    const { clock, fired, timers } = setup();
    timers.touch("dev");
    clock.advance(20 * MIN);
    timers.touch("qa");
    clock.advance(35 * MIN);
    expect(fired.map((f) => f.key)).toEqual(["dev"]);
    clock.advance(20 * MIN);
    expect(fired.map((f) => f.key)).toEqual(["dev", "qa"]);
  });

  it("re-arms an early timer instead of firing", () => {
    const { clock, fired, timers } = setup();
    timers.touch("dev");
    // A timer that fires before its deadline (the clock moved back).
    clock.time -= 10 * MIN;
    clock.advance(55 * MIN);
    expect(fired).toEqual([]);
    clock.advance(10 * MIN);
    expect(fired).toHaveLength(1);
  });

  it("says the cache is cold when the Mac slept past the cache time", () => {
    const { clock, fired, timers } = setup();
    timers.touch("dev");
    clock.sleep(90 * MIN);
    timers.recheck();
    clock.advance(0);
    expect(fired).toEqual([{ key: "dev", cold: true }]);
  });

  it("goes on counting from a saved time after a restart", () => {
    const { clock, fired, timers } = setup();
    timers.restore("dev", clock.now() - 40 * MIN);
    clock.advance(14 * MIN);
    expect(fired).toEqual([]);
    clock.advance(1 * MIN);
    expect(fired).toHaveLength(1);
  });

  it("does not arm a restored compacted session", () => {
    const { clock, fired, timers } = setup();
    timers.restore("dev", clock.now() - 400 * MIN, true);
    clock.advance(500 * MIN);
    expect(fired).toEqual([]);
  });

  it("forgets a session completely", () => {
    const { clock, fired, timers } = setup();
    timers.touch("dev");
    timers.forget("dev");
    clock.advance(100 * MIN);
    expect(fired).toEqual([]);
    expect(timers.lastActivity("dev")).toBeUndefined();
  });
});
