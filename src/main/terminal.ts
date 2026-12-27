// One terminal at a time, running an official CLI. Output goes to the window and nowhere
// else: it is never written to disk, so a pasted sign-in code is not kept.
import * as pty from "node-pty";
import { findCli } from "./clis";
import { childEnv, findBinary, searchPath } from "./env";
import { launch, signalTree } from "./process";

export interface Events {
  data(session: number, data: string): void;
  exit(session: number, code: number): void;
}

interface Running {
  session: number;
  child: pty.IPty;
  stopping: boolean;
  done: boolean;
  exited: Promise<void>;
}

const KILL_AFTER_MS = 2000;
const alive = new Set<Running>();
let current: Running | undefined;
let sessions = 0;

/** Sends a signal to the CLI and what it started (it leads its own process group). Test: test/terminal.test.ts */
function signal(running: Running, name: NodeJS.Signals): void {
  try {
    signalTree(running.child.pid, name);
  } catch {
    // the whole group is already gone
  }
}

/**
 * Asks one CLI to stop and forces it after 2 seconds. Side effect: kills its process group.
 * Processes that moved to a group of their own are not reached. Test: test/terminal.test.ts
 */
function end(running: Running): Promise<void> {
  if (running.done) return running.exited;
  running.stopping = true;
  signal(running, "SIGHUP");
  const timer = setTimeout(() => signal(running, "SIGKILL"), KILL_AFTER_MS);
  return running.exited.finally(() => clearTimeout(timer));
}

/** Stops the open terminal, if it is the named session or none is named. Test: test/terminal.test.ts */
export function stopTerminal(session?: number): Promise<void> {
  if (!current || (session !== undefined && current.session !== session)) return Promise.resolve();
  return end(current);
}

/** Stops every CLI that has not exited yet; used on quit. Test: test/terminal.test.ts */
export async function stopAllTerminals(): Promise<void> {
  await Promise.all([...alive].map(end));
}

/** Whether any started CLI has not exited yet. Test: test/terminal.test.ts */
export function hasTerminal(): boolean {
  return alive.size > 0;
}

/** A column or row count from the window, or the fallback when it is not sensible. Test: test/terminal.test.ts */
function size(value: unknown, fallback: number): number {
  return Number.isInteger(value) && (value as number) >= 2 && (value as number) <= 1000 ? (value as number) : fallback;
}

/**
 * Starts a program in a terminal and returns its session number. Side effects: stops the
 * open terminal first, starts a process, and reports output and exit to `events`.
 * Test: test/terminal.test.ts
 */
export function spawnTerminal(
  binary: string,
  args: string[],
  cwd: string,
  env: Record<string, string>,
  cols: unknown,
  rows: unknown,
  events: Events,
): number {
  void stopTerminal();
  // OpenCode 2 believes PWD over the folder it is started in.
  env = { ...env, PWD: cwd };
  const program = launch(binary, args, env);
  const child = pty.spawn(program.file, program.args, {
    name: "xterm-256color",
    cwd,
    cols: size(cols, 100),
    rows: size(rows, 30),
    env,
  });
  let finished!: () => void;
  const running: Running = {
    session: ++sessions,
    child,
    stopping: false,
    done: false,
    exited: new Promise((resolve) => (finished = resolve)),
  };
  current = running;
  alive.add(running);
  child.onData((data) => events.data(running.session, data));
  child.onExit(({ exitCode }) => {
    // After a stop, also end anything left in the group; on Windows the stop ended the whole tree.
    if (running.stopping && process.platform !== "win32") signal(running, "SIGKILL");
    running.done = true;
    alive.delete(running);
    if (current === running) current = undefined;
    finished();
    events.exit(running.session, exitCode);
  });
  return running.session;
}

/**
 * Opens one of the four CLIs, to use it or to sign in. Only names and actions from the fixed
 * lists are accepted. Side effects: as spawnTerminal. Checked by: pnpm smoke.
 */
export async function startTerminal(
  id: unknown,
  action: unknown,
  cwd: string,
  cols: unknown,
  rows: unknown,
  events: Events,
): Promise<number> {
  const cli = findCli(id);
  if (action !== "run" && action !== "signin") throw new Error("Unknown action");
  const path = await searchPath();
  const binary = findBinary(cli.id, path);
  if (!binary) throw new Error(`${cli.name} is not installed`);
  const args = action === "signin" ? cli.signInArgs : [];
  return spawnTerminal(binary, args, cwd, childEnv(process.env, path), cols, rows, events);
}

/** Sends typed input to the open terminal. Test: test/terminal.test.ts */
export function writeTerminal(session: unknown, data: unknown): void {
  if (current && current.session === session && typeof data === "string") current.child.write(data);
}

/** Tells the open CLI the new window size. Checked by: pnpm smoke. */
export function resizeTerminal(session: unknown, cols: unknown, rows: unknown): void {
  if (current && current.session === session) current.child.resize(size(cols, 100), size(rows, 30));
}
