// An app opened from Finder gets a short PATH, and a plain login shell misses CLIs that are
// added in .zshrc. So the PATH is asked from an interactive login shell.
// Only PATH is taken from the shell: other variables set in shell files are not seen.
import { spawn } from "node:child_process";
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";

const MARK = "__AI_DESKTOP__";
const WINDOWS = process.platform === "win32";

/** Folders where the CLIs are usually installed, used besides the shell's PATH. Test: test/main.test.ts */
export function knownDirs(): string[] {
  const home = homedir();
  if (WINDOWS) {
    const local = process.env.LOCALAPPDATA ?? join(home, "AppData", "Local");
    return [
      join(process.env.APPDATA ?? join(home, "AppData", "Roaming"), "npm"),
      join(home, ".local", "bin"),
      join(home, ".opencode", "bin"),
      join(local, "Programs", "OpenAI", "Codex", "bin"),
      join(local, "agy", "bin"),
      join(local, "pnpm"),
      join(process.env.ProgramFiles ?? "C:\\Program Files", "nodejs"),
    ];
  }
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
  const dirs = lists.flatMap((list) => list.split(delimiter)).filter((dir) => isAbsolute(dir));
  return [...new Set(dirs)].join(delimiter);
}

/**
 * Runs the user's shell to read its PATH; gives "" on failure or after 10 seconds.
 * Side effect: runs the shell's start-up files. The shell gets no input and its own process
 * group, so it cannot wait for an answer or take over a terminal. Checked by: pnpm smoke.
 * On Windows a program keeps the PATH it was started with, so there PowerShell, without its start-up
 * files, reads the saved one, which has what was installed since.
 */
function shellPath(): Promise<string> {
  return new Promise((resolve) => {
    const shell = WINDOWS
      ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
      : process.env.SHELL || userInfo().shell || "/bin/zsh";
    const saved = ["Machine", "User"].map((from) => `[Environment]::GetEnvironmentVariable('Path', '${from}')`).join(" + ';' + ");
    const args = WINDOWS
      ? ["-NoProfile", "-NonInteractive", "-Command", `[Console]::OutputEncoding = [Text.Encoding]::UTF8; '${MARK}' + ${saved} + '${MARK}'`]
      : ["-lic", `printf '%s%s%s' '${MARK}' "$PATH" '${MARK}'`];
    let output = "";
    // Prints PATH only, never the rest of the environment.
    const child = spawn(shell, args, {
      detached: !WINDOWS,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const timer = setTimeout(() => {
      try {
        if (WINDOWS) child.kill();
        else process.kill(-child.pid!, "SIGKILL");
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

/**
 * The program an npm or pnpm `.cmd` file starts, or undefined for any other file. Such a file is
 * never run itself: cmd.exe would read a prompt's quotes and signs as commands. Test: test/main.test.ts
 */
export function shimTarget(file: string): string | undefined {
  const found = /"%(?:~dp0|dp0%)\\?([^"%]+)"\s+%\*/.exec(readFileSync(file, "utf8"))?.[1];
  const target = found && join(dirname(file), found);
  return target && statSync(target).isFile() ? target : undefined;
}

/** The first executable file with this name in the PATH list. Test: test/main.test.ts */
export function findBinary(name: string, path: string): string | undefined {
  for (const dir of path.split(delimiter)) {
    // Windows starts only files with these endings; the bare name is a script for other shells.
    for (const ending of WINDOWS ? [".exe", ".cmd"] : [""]) {
      const file = join(dir, name + ending);
      try {
        accessSync(file, constants.X_OK);
        const found = ending === ".cmd" ? shimTarget(file) : file;
        if (found && statSync(found).isFile()) return found;
      } catch {
        // not in this folder
      }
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
    // Windows does not tell `Path` from `PATH`, so a second spelling must not stay beside ours.
    const name = WINDOWS ? key.toUpperCase() : key;
    if (value !== undefined && !REMOVED.test(name) && name !== "PATH") env[key] = value;
  }
  env.PATH = path;
  env.TERM = "xterm-256color";
  env.LANG ??= "en_US.UTF-8";
  return env;
}
