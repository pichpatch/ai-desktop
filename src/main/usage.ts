// How much of each subscription is left, read only from what the CLI itself reports.
// Codex and agy answer for free. Claude reports it only during a run, so reading it costs quota.
import { spawn } from "node:child_process";
import { homedir } from "node:os";

/** One usage window, with the share left kept between 0 and 100. Test: test/usage.test.ts */
export function window(label: string, leftPercent: number, resetsAt?: number): UsageWindow {
  const left = Math.round(Math.min(100, Math.max(0, leftPercent)));
  return { label, leftPercent: left, ...(resetsAt && Number.isFinite(resetsAt) ? { resetsAt } : {}) };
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
    .map((l) => window(span(l.windowDurationMins), 100 - l.usedPercent, l.resetsAt));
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
    .map(([key, label]) => window(label, 100 - all[key].utilization * 100, all[key].resetsAt));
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
    const child = spawn(binary, args, { cwd: homedir(), env, stdio: ["pipe", "pipe", "ignore"] });
    let rest = "";
    const done = (windows: UsageWindow[]) => {
      clearTimeout(timer);
      child.kill("SIGKILL");
      resolve(windows);
    };
    const timer = setTimeout(() => done([]), timeout);
    child.on("error", () => done([]));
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

/** Codex usage through its app server. Sends no prompt, so it uses no quota. Checked by: pnpm smoke. */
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

// A one-word run on the smallest model: no tools, skills or MCP servers, and no saved session.
const CLAUDE_ARGS = [
  "-p", "reply ok", "--model", "haiku", "--output-format", "stream-json", "--verbose",
  "--no-session-persistence", "--disable-slash-commands", "--strict-mcp-config", "--tools", "",
];

let claudeLast: CliUsage = { windows: [], note: "Usage not read yet" };

/** What the last Claude read in this app session found. */
export function lastClaudeUsage(): CliUsage {
  return claudeLast;
}

/**
 * Reads Claude usage. Side effect: sends one tiny request, which uses a little quota, so it
 * runs only when the user asks. The result is kept in memory only. Checked by hand.
 */
export async function claudeUsage(binary: string, env: NodeJS.ProcessEnv): Promise<CliUsage> {
  const windows = await readLines(binary, CLAUDE_ARGS, env, "", claudeWindows, 90_000);
  const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  claudeLast = windows.length ? { windows, note: `Read at ${time}` } : { windows, note: "Could not read usage" };
  return claudeLast;
}
