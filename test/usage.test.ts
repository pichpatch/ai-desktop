// Usage parsing and the line reader, with stand-in programs.
import { describe, expect, it } from "vitest";
import { claudeWindows, codexWindows, readLines, window } from "../src/main/usage";

describe("usage", () => {
  it("keeps the share left between 0 and 100 and drops a bad reset time", () => {
    expect(window("5h", 120, NaN)).toEqual({ label: "5h", leftPercent: 100 });
    expect(window("5h", -3, 10)).toEqual({ label: "5h", leftPercent: 0, resetsAt: 10 });
  });

  it("reads the two Codex windows from the answer to the usage request only", () => {
    const limits = {
      primary: { usedPercent: 44, windowDurationMins: 300, resetsAt: 1 },
      secondary: { usedPercent: 30, windowDurationMins: 10080, resetsAt: 2 },
    };
    expect(codexWindows({ id: 1, result: {} })).toBeUndefined();
    expect(codexWindows({ id: 2, error: {} })).toEqual([]);
    expect(codexWindows({ id: 2, result: { rateLimits: limits } })).toEqual([
      { label: "5h", leftPercent: 56, resetsAt: 1 },
      { label: "weekly", leftPercent: 70, resetsAt: 2 },
    ]);
  });

  it("reads the Claude rate limit event", () => {
    const unifiedWindows = { five_hour: { utilization: 0.57, resetsAt: 1 }, seven_day: { utilization: 0.13 } };
    expect(claudeWindows({ type: "result" })).toBeUndefined();
    expect(claudeWindows({ type: "rate_limit_event", rate_limit_info: { unifiedWindows } })).toEqual([
      { label: "5h", leftPercent: 43, resetsAt: 1 },
      { label: "weekly", leftPercent: 87 },
    ]);
  });

  it("returns the first answer from a program and ends it", async () => {
    const script = `echo noise; echo '{"n":1}'; sleep 30`;
    const pick = (v: any) => (v?.n ? [window("x", v.n)] : undefined);
    expect(await readLines("/bin/sh", ["-c", script], {}, "", pick)).toEqual([{ label: "x", leftPercent: 1 }]);
  });

  it("returns nothing when the program ends, hangs or cannot start", async () => {
    const none = () => undefined;
    expect(await readLines("/bin/sh", ["-c", "exit 1"], {}, "", none)).toEqual([]);
    expect(await readLines("/bin/sleep", ["30"], {}, "", none, 100)).toEqual([]);
    expect(await readLines("/nowhere", [], {}, "", none)).toEqual([]);
  });
});
