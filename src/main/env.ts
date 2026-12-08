// An app opened from Finder gets a short PATH, and a plain login shell misses CLIs that are
// added in .zshrc. So the PATH is asked from an interactive login shell, once.
import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

const MARK = "__AI_DESKTOP__";

function knownDirs(): string[] {
  const home = homedir();
  return [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(home, ".local/bin"),
    join(home, ".opencode/bin"),
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ];
}

export function extractPath(output: string): string {
  const parts = output.split(MARK);
  return parts.length >= 3 ? parts[1] : "";
}

export function mergePath(...lists: string[]): string {
  const dirs = lists.flatMap((list) => list.split(delimiter)).filter((dir) => dir.startsWith("/"));
  return [...new Set(dirs)].join(delimiter);
}

function shellPath(): Promise<string> {
  return new Promise((resolve) => {
    const shell = process.env.SHELL || "/bin/zsh";
    // Prints PATH only, never the rest of the environment.
    execFile(
      shell,
      ["-lic", `printf '%s%s%s' '${MARK}' "$PATH" '${MARK}'`],
      { timeout: 10_000, encoding: "utf8" },
      (_error, stdout) => resolve(extractPath(stdout ?? "")),
    );
  });
}

let cached: Promise<string> | undefined;

export function searchPath(): Promise<string> {
  cached ??= shellPath().then((found) => mergePath(found, process.env.PATH ?? "", knownDirs().join(delimiter)));
  return cached;
}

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

// Subscription runs must not pick up an API key, and must not think they run inside
// another Claude Code session.
const REMOVED = /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|OPENAI_API_KEY|CODEX_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|OPENCODE_API_KEY|CLAUDECODE|CLAUDE_CODE_.*)$/;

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
