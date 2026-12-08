// An app opened from Finder gets a short PATH, and a plain login shell misses CLIs that are
// added in .zshrc. So the PATH is asked from an interactive login shell.
// Only PATH is taken from the shell: other variables set in shell files are not seen.
import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { delimiter, join } from "node:path";

const MARK = "__AI_DESKTOP__";

/** Folders where the CLIs are usually installed, used besides the shell's PATH. Test: test/main.test.ts */
export function knownDirs(): string[] {
  const home = homedir();
  return [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(home, ".local/bin"),
    join(home, ".claude/local"),
    join(home, ".opencode/bin"),
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ];
}

/** The text between the two marks, ignoring what shell files print. Test: test/main.test.ts */
export function extractPath(output: string): string {
  const parts = output.split(MARK);
  return parts.length >= 3 ? parts[1] : "";
}

/** Joins PATH lists, keeping the first of each absolute folder. Test: test/main.test.ts */
export function mergePath(...lists: string[]): string {
  const dirs = lists.flatMap((list) => list.split(delimiter)).filter((dir) => dir.startsWith("/"));
  return [...new Set(dirs)].join(delimiter);
}

/**
 * Runs the user's shell to read its PATH; gives "" on failure or after 10 seconds.
 * Side effect: runs the shell's start-up files. The shell gets no input and its own process
 * group, so it cannot wait for an answer or take over a terminal. Checked by: pnpm smoke.
 */
function shellPath(): Promise<string> {
  return new Promise((resolve) => {
    const shell = process.env.SHELL || userInfo().shell || "/bin/zsh";
    let output = "";
    // Prints PATH only, never the rest of the environment.
    const child = spawn(shell, ["-lic", `printf '%s%s%s' '${MARK}' "$PATH" '${MARK}'`], {
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        // already gone
      }
      resolve(extractPath(output));
    }, 10_000);
    const done = () => {
      clearTimeout(timer);
      resolve(extractPath(output));
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
      // Do not wait for the pipe to close: a background job in a shell file can hold it open.
      if (extractPath(output)) done();
    });
    child.on("close", done);
    child.on("error", done);
  });
}

let cached: Promise<string> | undefined;

/**
 * The folders to search for CLIs. Side effect: caches the answer; `refresh` asks the shell
 * again, so a new install is found. A failed shell answer is not kept. Checked by: pnpm smoke.
 */
export function searchPath(refresh = false): Promise<string> {
  if (!cached || refresh) {
    const asked: Promise<string> = shellPath().then((found) => {
      if (!found && cached === asked) cached = undefined;
      return mergePath(found, process.env.PATH ?? "", knownDirs().join(delimiter));
    });
    cached = asked;
  }
  return cached;
}

/** The first executable file with this name in the PATH list. Test: test/main.test.ts */
export function findBinary(name: string, path: string): string | undefined {
  for (const dir of path.split(delimiter)) {
    const file = join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch {
      // not in this folder
    }
  }
  return undefined;
}

// Subscription runs must not pick up an API key or another endpoint, and must not think
// they run inside another Claude Code session.
const REMOVED = /^(.+_API_KEY|.+_AUTH_TOKEN|ANTHROPIC_BASE_URL|OPENAI_BASE_URL|CLAUDECODE|CLAUDE_CODE_.*)$/;

/** The environment a CLI is started with: ours without keys, plus PATH. Test: test/main.test.ts */
export function childEnv(base: NodeJS.ProcessEnv, path: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined && !REMOVED.test(key)) env[key] = value;
  }
  env.PATH = path;
  env.TERM = "xterm-256color";
  env.LANG ??= "en_US.UTF-8";
  return env;
}
