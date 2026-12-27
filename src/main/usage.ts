// How much of each subscription is left, read only from what the CLI itself reports.
// Claude, Codex and agy answer for free: no model request is sent. OpenCode needs a key: opencode-usage.ts.
import { type ChildProcess, spawn } from "node:child_process";
import { homedir } from "node:os";
import { launch, OWN_GROUP, signalChild } from "./process";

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

/**
 * The answer of `claude -p /usage` to its usage windows: the 5 hour one, the weekly one, and
 * a weekly one per model that has its own limit. Test: test/usage.test.ts
 */
export function claudeWindows(answer: any): UsageWindow[] | undefined {
  if (answer?.type !== "result" || typeof answer.result !== "string") return undefined;
  const lines = answer.result.matchAll(/^Current (session|week)(?: \((.+?)\))?: ([\d.]+)% used(?: · resets (.+))?$/gm);
  return [...lines]
    .filter(([, , , used]) => Number.isFinite(Number(used)))
    .map(([, kind, model = "all models", used, resets]) => {
      const label = kind === "session" ? "5h" : model === "all models" ? "weekly" : `weekly ${model}`;
      return { ...usageWindow(label, 100 - Number(used)), ...(resets ? { resets } : {}) };
    });
}

// Usage programs still running, so that quitting can end them.
const running = new Set<ChildProcess>();

/** Kills a program and everything it started. Test: test/usage.test.ts */
function kill(child: ChildProcess): void {
  signalChild(child, "SIGKILL");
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
    const program = launch(binary, args, env);
    const child = spawn(program.file, program.args, { cwd: homedir(), env, stdio: ["pipe", "pipe", "ignore"], ...OWN_GROUP });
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

// `/usage` is answered by the CLI itself. The small model is named so that a CLI which took it
// for a prompt would cost very little; safe mode loads no CLAUDE.md, hook, plugin or MCP server.
const CLAUDE_ARGS = [
  "-p", "/usage", "--safe-mode", "--model", "haiku", "--output-format", "json",
  "--no-session-persistence", "--strict-mcp-config", "--tools", "",
];

// Set once an answer shows that `/usage` was sent to a model; no more reads in this app run.
let claudeCharged = false;

/**
 * Claude usage from its own `/usage` command. Side effect: starts Claude, then ends it. Sends
 * no model request, so it uses no quota; if an answer ever reports a turn or a cost, reading
 * stops until the app restarts. Test: test/status.test.ts, test/usage.test.ts
 */
export async function claudeUsage(binary: string, env: NodeJS.ProcessEnv): Promise<CliUsage> {
  const stopped = { windows: [], note: "Usage reading stopped: it was not free" };
  if (claudeCharged) return stopped;
  const windows = await readLines(binary, CLAUDE_ARGS, env, "", (answer: any) => {
    if (answer?.num_turns > 0 || answer?.total_cost_usd > 0) claudeCharged = true;
    return claudeWindows(answer);
  });
  if (claudeCharged) return stopped;
  return { windows, note: windows.length ? "" : "Usage unknown" };
}
