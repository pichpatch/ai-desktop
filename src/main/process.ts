// How programs are started and ended on macOS and on Windows, which has no process groups or signals.
import { type ChildProcess, spawnSync } from "node:child_process";
import { delimiter, join } from "node:path";
import { findBinary, knownDirs } from "./env";

const WINDOWS = process.platform === "win32";

/**
 * Spawn options for a program that is ended together with what it starts: a process group of its
 * own, or on Windows a hidden console, which the programs it starts share instead of opening one.
 */
export const OWN_GROUP = WINDOWS ? { windowsHide: true } : { detached: true };

/**
 * Signals a program and everything it started. Windows has no polite signal: there the whole tree
 * ends at once, whatever `name` is; the own small tools of Git's shell (`sleep`) can be outside that
 * tree and then end by themselves. Throws or does nothing when it is gone. Test: test/terminal.test.ts
 */
export function signalTree(pid: number, name: NodeJS.Signals): void {
  if (!WINDOWS) return void process.kill(-pid, name);
  const taskkill = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
  // Waited for, so that quitting the app cannot come first.
  spawnSync(taskkill, ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 5000 });
}

/** The same for a child, never throwing. Test: test/usage.test.ts, test/team-files.test.ts */
export function signalChild(child: ChildProcess, name: NodeJS.Signals): void {
  // On Windows the id of a program that ended names no tree, and may already be another's.
  if (!child.pid || (WINDOWS && (child.exitCode !== null || child.signalCode !== null))) return;
  try {
    signalTree(child.pid, name);
  } catch {
    // already gone
  }
}

/**
 * What to really start for a CLI that `findBinary` found: itself, or on Windows node with the
 * script when npm installed it as one. Test: test/status.test.ts
 */
export function launch(binary: string, args: string[], env: NodeJS.ProcessEnv): { file: string; args: string[] } {
  if (!WINDOWS || /\.(exe|com)$/i.test(binary)) return { file: binary, args };
  const path = [env.PATH, process.env.PATH, ...knownDirs()].filter(Boolean).join(delimiter);
  return { file: findBinary("node", path) ?? "node.exe", args: [binary, ...args] };
}
