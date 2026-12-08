// Usage parsing and the line reader, with stand-in programs.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  claudeUsage,
  claudeWindows,
  codexWindows,
  lastClaudeUsage,
  readLines,
  stopUsage,
  usageWindow,
} from "../src/main/usage";

const dir = mkdtempSync(join(tmpdir(), "ai-desktop-usage-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("usage", () => {
  it("keeps the share left between 0 and 100 and drops a bad reset time", () => {
    expect(usageWindow("5h", 120, NaN)).toEqual({ label: "5h", leftPercent: 100 });
    expect(usageWindow("5h", -3, 10)).toEqual({ label: "5h", leftPercent: 0, resetsAt: 10 });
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
    const pick = (v: any) => (v?.n ? [usageWindow("x", v.n)] : undefined);
    expect(await readLines("/bin/sh", ["-c", script], {}, "", pick)).toEqual([{ label: "x", leftPercent: 1 }]);
  });

  it("returns nothing when the program ends, hangs or cannot start", async () => {
    const none = () => undefined;
    expect(await readLines("/bin/sh", ["-c", "exit 1"], {}, "", none)).toEqual([]);
    expect(await readLines("/bin/sleep", ["30"], {}, "", none, 100)).toEqual([]);
    expect(await readLines("/nowhere", [], {}, "", none)).toEqual([]);
  });

  it("names a window that is not a whole number of hours", () => {
    const primary = { usedPercent: 0, windowDurationMins: 90 };
    expect(codexWindows({ id: 2, result: { rateLimits: { primary } } })).toEqual([{ label: "90m", leftPercent: 100 }]);
  });

  it("sends its input to a program that waits for it", async () => {
    const pick = (v: any) => [usageWindow("x", v.n)];
    const script = `read line; echo "$line"; sleep 30`;
    expect(await readLines("/bin/sh", ["-c", script], {}, '{"n":5}\n', pick)).toEqual([{ label: "x", leftPercent: 5 }]);
  });

  it("ends a running read together with what it started", async () => {
    // The background sleep holds the output open, so the read ends only if it is killed too.
    const read = readLines("/bin/sh", ["-c", "/bin/sleep 30 & wait"], {}, "", () => undefined);
    setTimeout(stopUsage, 100);
    expect(await read).toEqual([]);
  });

  it("leaves nothing running after an answer", async () => {
    const pick = () => [usageWindow("x", 1)];
    for (let i = 0; i < 20; i++) await readLines("/bin/sh", ["-c", "echo 1; /bin/sleep 7.31"], {}, "", pick);
    await new Promise((done) => setTimeout(done, 500));
    // pgrep exits with 1 when nothing matches.
    expect(() => execFileSync("/usr/bin/pgrep", ["-f", "^/bin/sleep 7[.]31"])).toThrow();
  });

  it("shares one Claude read between two asks and keeps the result", async () => {
    const binary = join(dir, "claude");
    const event = { type: "rate_limit_event", rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.5 } } } };
    writeFileSync(binary, `#!/bin/sh\necho '${JSON.stringify(event)}'\n`);
    chmodSync(binary, 0o755);
    const [first, second] = [claudeUsage(binary, {}), claudeUsage(binary, {})];
    expect(second).toBe(first);
    expect((await first).windows).toEqual([{ label: "5h", leftPercent: 50 }]);
    expect(lastClaudeUsage()).toBe(await first);
  });
});
