import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { CLIS, type Cli, type Verdict } from "./clis";
import { childEnv, findBinary, searchPath } from "./env";
import { claudeUsage, codexUsage } from "./usage";

/**
 * Runs one CLI's own status command and reads the answer. Side effect: starts that CLI, for
 * at most 30 seconds. The output is parsed and dropped, never logged. Test: test/status.test.ts
 */
export function ask(cli: Cli, binary: string, path: string): Promise<Verdict> {
  return new Promise((resolve) => {
    const child = execFile(
      binary,
      cli.statusArgs,
      { cwd: homedir(), env: childEnv(process.env, path), timeout: 30_000, encoding: "utf8" },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
        if (error?.killed && error.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
          return resolve({ state: "unknown", detail: "The status check timed out" });
        }
        // Standard output first, so a warning on stderr cannot spoil it. Codex answers on stderr.
        const first = cli.parse(stdout, code);
        resolve(first.state === "unknown" ? cli.parse(`${stdout}\n${stderr}`, code) : first);
      },
    );
    // A status command must never wait for typed input.
    child.stdin?.end();
  });
}

/**
 * The PATH to check in. The shell is asked again only when a CLI is missing, so that a new
 * install is found without running the shell files on every check. Checked by: pnpm smoke.
 */
async function currentPath(): Promise<string> {
  const path = await searchPath();
  return CLIS.every((cli) => findBinary(cli.id, path)) ? path : searchPath(true);
}

/**
 * The usage to show for a CLI. Side effects: starts Claude or Codex; for OpenCode with a saved key,
 * one request to its usage address. Test: test/status.test.ts
 */
async function usageOf(
  cli: Cli,
  binary: string | undefined,
  path: string,
  verdict: Verdict,
  opencode?: () => Promise<CliUsage>,
): Promise<CliUsage> {
  // A saved key works whatever the CLI says, and must stay removable when the CLI is gone.
  if (cli.id === "opencode" && opencode) {
    const usage = await opencode();
    return binary || usage.key ? usage : { windows: [], note: "" };
  }
  if (!binary || verdict.state !== "logged-in") return { windows: [], note: "" };
  if (cli.id === "codex") return codexUsage(binary, childEnv(process.env, path));
  if (cli.id === "claude") return claudeUsage(binary, childEnv(process.env, path));
  return verdict.usage ?? { windows: [], note: "Usage not available" };
}

/**
 * The login state and usage of all four CLIs. Side effects: may ask the shell for PATH, and
 * runs each installed CLI's status command. Uses no quota. Test: test/status.test.ts
 */
export async function allStatuses(searchIn?: string, opencode?: () => Promise<CliUsage>): Promise<CliStatus[]> {
  const path = searchIn ?? (await currentPath());
  return Promise.all(
    CLIS.map(async (cli) => {
      const binary = findBinary(cli.id, path);
      const verdict: Verdict = binary ? await ask(cli, binary, path) : { state: "not-installed", detail: "" };
      const usage = await usageOf(cli, binary, path, verdict, opencode);
      const left = usage.windows.length ? Math.min(...usage.windows.map((w) => w.leftPercent)) : undefined;
      return { id: cli.id, name: cli.name, state: verdict.state, detail: verdict.detail, usage, ...(left === undefined ? {} : { left }) };
    }),
  );
}
