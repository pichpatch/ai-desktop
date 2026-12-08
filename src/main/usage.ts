// How much of each subscription is left, read only from what the CLI itself reports.
// Codex and agy answer for free. Claude reports it only during a run, so reading it costs quota.
import { type ChildProcess, spawn } from "node:child_process";
import { homedir } from "node:os";

/** One usage window, with the share left kept between 0 and 100. Test: test/usage.test.ts */
export function usageWindow(label: string, leftPercent: number, resetsAt?: number): UsageWindow {
  const left = Math.round(Math.min(100, Math.max(0, leftPercent)));
  return { label, leftPercent: left, ...(Number.isFinite(resetsAt) ? { resetsAt } : {}) };
}

/** A window length in minutes as a short name. Test: test/usage.test.ts */
function span(minutes: number): string {
  if (minutes === 10080) return "weekly";
  return minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;
}

/** One line of `codex app-server` to the answer of the usage request. Test: test/usage.test.ts */
export function codexWindows(message: any): UsageWindow[] | undefined {
  if (message?.id !== 2) return undefined;
  const limits = message.result?.rateLimits;
  return [limits?.primary, limits?.secondary]
    .filter((l) => typeof l?.usedPercent === "number" && typeof l?.windowDurationMins === "number")
    .map((l) => usageWindow(span(l.windowDurationMins), 100 - l.usedPercent, l.resetsAt));
}

/** One line of a Claude `stream-json` run to its usage windows. Test: test/usage.test.ts */
export function claudeWindows(event: any): UsageWindow[] | undefined {
  if (event?.type !== "rate_limit_event") return undefined;
  const all = event.rate_limit_info?.unifiedWindows ?? {};
  return [
    ["five_hour", "5h"],
    ["seven_day", "weekly"],
  ]
    .filter(([key]) => typeof all[key]?.utilization === "number")
    .map(([key, label]) => usageWindow(label, 100 - all[key].utilization * 100, all[key].resetsAt));
}

// Usage programs still running, so that quitting can end them.
const running = new Set<ChildProcess>();

/** Kills a program and everything it started. Test: test/usage.test.ts */
function kill(child: ChildProcess): void {
  try {
    if (child.pid) process.kill(-child.pid, "SIGKILL");
  } catch {
    // already gone
  }
}

/** Ends every usage read that is still running. Test: test/usage.test.ts */
export function stopUsage(): void {
  for (const child of running) kill(child);
}

/**
 * Runs a program that prints one JSON value per line, and returns the first answer `pick`
 * finds, or no windows. Side effects: starts the program in the home folder and ends it
 * when answered or after `timeout`. Test: test/usage.test.ts
 */
export function readLines(
  binary: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  input: string,
  pick: (value: unknown) => UsageWindow[] | undefined,
  timeout = 30_000,
): Promise<UsageWindow[]> {
  return new Promise((resolve) => {
    const child = spawn(binary, args, { cwd: homedir(), env, stdio: ["pipe", "pipe", "ignore"], detached: true });
    running.add(child);
    let rest = "";
    const done = (windows: UsageWindow[]) => {
      clearTimeout(timer);
      kill(child);
      running.delete(child);
      resolve(windows);
    };
    const timer = setTimeout(() => done([]), timeout);
    child.on("error", () => done([]));
    // Once more when the program is gone: the first kill can miss what it was just starting.
    child.on("exit", () => kill(child));
    child.on("close", () => done([]));
    child.stdin.on("error", () => {});
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        let found: UsageWindow[] | undefined;
        try {
          found = pick(JSON.parse(line));
        } catch {
          continue;
        }
        if (found) return done(found);
      }
    });
    // The app server stops when its input closes, so only a one-shot run gets it closed.
    if (input) child.stdin.write(input);
    else child.stdin.end();
  });
}

/**
 * Codex usage through its app server. Side effect: starts that server, then ends it. Sends no
 * prompt, so it uses no quota. Test: test/status.test.ts
 */
export async function codexUsage(binary: string, env: NodeJS.ProcessEnv): Promise<CliUsage> {
  const input = [
    { id: 1, method: "initialize", params: { clientInfo: { name: "ai-desktop", version: "0.0.1" } } },
    { method: "initialized" },
    { id: 2, method: "account/rateLimits/read" },
  ]
    .map((m) => `${JSON.stringify(m)}\n`)
    .join("");
  const windows = await readLines(binary, ["app-server"], env, input, codexWindows);
  return { windows, note: windows.length ? "" : "Usage unknown" };
}

// A one-word run on the smallest model. Safe mode leaves out CLAUDE.md, hooks, plugins and
// MCP servers; the rest turns off tools and skills and saves no session.
const CLAUDE_ARGS = [
  "-p", "reply ok", "--safe-mode", "--model", "haiku", "--output-format", "stream-json", "--verbose",
  "--no-session-persistence", "--disable-slash-commands", "--strict-mcp-config", "--tools", "",
];

let claudeLast: CliUsage = { windows: [], note: "Usage not read yet" };

/** What the last Claude read in this app session found. Test: test/usage.test.ts */
export function lastClaudeUsage(): CliUsage {
  return claudeLast;
}

let claudeReading: Promise<CliUsage> | undefined;

/**
 * Reads Claude usage. Side effect: sends one tiny request, which uses a little quota, so it
 * runs only when the user asks. A second ask while one runs shares its answer. The result is
 * kept in memory only. Test: test/usage.test.ts
 */
export function claudeUsage(binary: string, env: NodeJS.ProcessEnv): Promise<CliUsage> {
  claudeReading ??= readLines(binary, CLAUDE_ARGS, env, "", claudeWindows, 90_000)
    .then((windows) => {
      const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      claudeLast = { windows, note: windows.length ? `Read at ${time}` : "Could not read usage" };
      return claudeLast;
    })
    .finally(() => (claudeReading = undefined));
  return claudeReading;
}
