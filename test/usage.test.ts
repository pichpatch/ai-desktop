// Usage parsing and the line reader, with stand-in programs.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SH, standIn, WINDOWS } from "./stand-in";
import { claudeUsage, claudeWindows, codexWindows, readLines, stopUsage, usageWindow } from "../src/main/usage";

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

  it("reads the windows from Claude's /usage answer", () => {
    const result = [
      "You are currently using your subscription",
      "",
      "Current session: 66% used · resets Dec 8 at 1:49pm (Asia/Bangkok)",
      "Current week (all models): 14% used",
      "Current week (Fable): 19.5% used · resets Dec 13",
      "Last 24h · 616 requests",
      "  91%  Give subagents a cheaper model",
    ].join("\n");
    expect(claudeWindows({ type: "system" })).toBeUndefined();
    expect(claudeWindows({ type: "result", result: "API Error" })).toEqual([]);
    expect(claudeWindows({ type: "result", result })).toEqual([
      { label: "5h", leftPercent: 34, resets: "Dec 8 at 1:49pm (Asia/Bangkok)" },
      { label: "weekly", leftPercent: 86 },
      { label: "weekly Fable", leftPercent: 81, resets: "Dec 13" },
    ]);
  });

  it("returns the first answer from a program and ends it", async () => {
    const script = `echo noise; echo '{"n":1}'; sleep 30`;
    const pick = (v: any) => (v?.n ? [usageWindow("x", v.n)] : undefined);
    expect(await readLines(SH, ["-c", script], {}, "", pick)).toEqual([{ label: "x", leftPercent: 1 }]);
  });

  it("returns nothing when the program ends, hangs or cannot start", async () => {
    const none = () => undefined;
    expect(await readLines(SH, ["-c", "exit 1"], {}, "", none)).toEqual([]);
    expect(await readLines(SH, ["-c", "sleep 30"], {}, "", none, 100)).toEqual([]);
    expect(await readLines("/nowhere", [], {}, "", none)).toEqual([]);
  });

  it("names a window that is not a whole number of hours", () => {
    const primary = { usedPercent: 0, windowDurationMins: 90 };
    expect(codexWindows({ id: 2, result: { rateLimits: { primary } } })).toEqual([{ label: "90m", leftPercent: 100 }]);
  });

  it("sends its input to a program that waits for it", async () => {
    const pick = (v: any) => [usageWindow("x", v.n)];
    const script = `read line; echo "$line"; sleep 30`;
    expect(await readLines(SH, ["-c", script], {}, '{"n":5}\n', pick)).toEqual([{ label: "x", leftPercent: 5 }]);
  });

  it("ends a running read together with what it started", async () => {
    // The background sleep holds the output open, so the read ends only if it is killed too.
    // On Windows a real program: the own tools of Git's shell are outside the process tree.
    const sleep = WINDOWS ? `'${process.execPath}' -e "setTimeout(() => {}, 30000)"` : "/bin/sleep 30";
    const read = readLines(SH, ["-c", `${sleep} & wait`], {}, "", () => undefined);
    setTimeout(stopUsage, WINDOWS ? 1500 : 100);
    expect(await read).toEqual([]);
  });

  it("leaves nothing running after an answer", async () => {
    const pick = () => [usageWindow("x", 1)];
    for (let i = 0; i < 20; i++) await readLines(SH, ["-c", "echo 1; /bin/sleep 7.31"], {}, "", pick);
    await new Promise((done) => setTimeout(done, 500));
    if (WINDOWS) {
      const list = '(Get-CimInstance Win32_Process -Filter "Name=\'sleep.exe\'").CommandLine';
      expect(execFileSync("powershell.exe", ["-NoProfile", "-Command", list], { encoding: "utf8" })).not.toContain("7.31");
      return;
    }
    // pgrep exits with 1 when nothing matches.
    expect(() => execFileSync("/usr/bin/pgrep", ["-f", "^/bin/sleep 7[.]31"])).toThrow();
    // Each start and end takes Windows some 300 ms.
  }, 30_000);

  it("copes with a week line without a model and drops an unreadable number", () => {
    const result = "Current week: 14% used\nCurrent session: 1.2.3% used";
    expect(claudeWindows({ type: "result", result })).toEqual([{ label: "weekly", leftPercent: 86 }]);
  });

  it("stops reading Claude usage once an answer was not free", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ai-desktop-usage-"));
    try {
      const answer = JSON.stringify({ type: "result", result: "Current session: 1% used", total_cost_usd: 0.01 });
      const binary = standIn(dir, "claude", `echo run >> '${dir}/runs'\necho '${answer}'`);
      for (let i = 0; i < 2; i++) {
        expect(await claudeUsage(binary, {})).toEqual({ windows: [], note: "Usage reading stopped: it was not free" });
      }
      expect(readFileSync(join(dir, "runs"), "utf8")).toBe("run\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
