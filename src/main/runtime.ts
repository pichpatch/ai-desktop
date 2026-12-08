// The real CLIs behind the engine. No Electron here, so a script can use it too.
import { runAgent } from "./agents";
import { findCli } from "./clis";
import { childEnv, findBinary, searchPath } from "./env";
import type { Deps } from "./engine";
import { opencodeOauth, type AgentCli } from "./models";
import { ask } from "./status";

/** The CLI's program and the PATH it was found in; asks the shell again when it is missing. */
async function find(cli: AgentCli): Promise<{ binary?: string; path: string }> {
  let path = await searchPath();
  if (!findBinary(cli, path)) path = await searchPath(true);
  return { binary: findBinary(cli, path), path };
}

/**
 * What the engine needs from the real world. Side effects: `check` runs a CLI's status
 * command, `start` runs an agent with every permission. Checked by: pnpm smoke, and by hand.
 */
export function realDeps(changed: Deps["changed"]): Deps {
  return {
    check: async (cli) => {
      const { binary, path } = await find(cli);
      if (!binary) return { state: "not-installed", detail: "", oauth: [] };
      let oauth: string[] = [];
      const known = findCli(cli);
      const verdict = await ask(
        {
          ...known,
          parse: (output, code) => {
            if (cli === "opencode") oauth = opencodeOauth(output);
            return known.parse(output, code);
          },
        },
        binary,
        path,
      );
      return { state: verdict.state, detail: verdict.detail, oauth };
    },
    start: async (request, onEvent) => {
      const { binary, path } = await find(request.cli);
      if (!binary) return { done: Promise.resolve({ error: "Not installed" }), stop: async () => {} };
      return runAgent(binary, childEnv(process.env, path), request, onEvent);
    },
    now: Date.now,
    changed,
  };
}
