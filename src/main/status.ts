import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { CLIS, type Cli, type Verdict } from "./clis";
import { childEnv, findBinary, searchPath } from "./env";

function ask(cli: Cli, binary: string, path: string): Promise<Verdict> {
  return new Promise((resolve) => {
    const child = execFile(
      binary,
      cli.statusArgs,
      { cwd: homedir(), env: childEnv(process.env, path), timeout: 30_000, encoding: "utf8" },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
        if (error?.killed) return resolve({ state: "unknown", detail: "The status check timed out" });
        // The output is parsed and dropped: it is never logged or stored.
        resolve(cli.parse(`${stdout}\n${stderr}`, code));
      },
    );
    // A status command must never wait for typed input.
    child.stdin?.end();
  });
}

export async function allStatuses(): Promise<CliStatus[]> {
  const path = await searchPath();
  return Promise.all(
    CLIS.map(async (cli) => {
      const binary = findBinary(cli.id, path);
      const verdict: Verdict = binary ? await ask(cli, binary, path) : { state: "not-installed", detail: "" };
      return { id: cli.id, name: cli.name, ...verdict };
    }),
  );
}
