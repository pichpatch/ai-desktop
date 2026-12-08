import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { CLIS, type Cli, type Verdict } from "./clis";
import { childEnv, findBinary, searchPath } from "./env";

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
 * The login state of all four CLIs. Side effects: may ask the shell for PATH, and runs each
 * installed CLI's status command. Test: test/status.test.ts
 */
export async function allStatuses(searchIn?: string): Promise<CliStatus[]> {
  const path = searchIn ?? (await currentPath());
  return Promise.all(
    CLIS.map(async (cli) => {
      const binary = findBinary(cli.id, path);
      const verdict: Verdict = binary ? await ask(cli, binary, path) : { state: "not-installed", detail: "" };
      return { id: cli.id, name: cli.name, ...verdict };
    }),
  );
}
