// One terminal at a time, running an official CLI. Output goes to the window and nowhere
// else: it is never written to disk, so a pasted sign-in code is not kept.
import * as pty from "node-pty";
import { findCli } from "./clis";
import { childEnv, findBinary, searchPath } from "./env";

interface Events {
  data(session: number, data: string): void;
  exit(session: number, code: number): void;
}

let current: { session: number; process: pty.IPty } | undefined;
let sessions = 0;

export function stopTerminal(session?: number): void {
  if (!current || (session !== undefined && current.session !== session)) return;
  const { process: running } = current;
  current = undefined;
  try {
    // The whole process group, so that nothing the CLI started is left behind.
    process.kill(-running.pid, "SIGHUP");
  } catch {
    running.kill();
  }
}

function size(value: unknown, fallback: number): number {
  return Number.isInteger(value) && (value as number) >= 2 && (value as number) <= 1000 ? (value as number) : fallback;
}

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

  stopTerminal();
  const session = ++sessions;
  const child = pty.spawn(binary, action === "signin" ? cli.signInArgs : [], {
    name: "xterm-256color",
    cwd,
    cols: size(cols, 100),
    rows: size(rows, 30),
    env: childEnv(process.env, path),
  });
  current = { session, process: child };
  child.onData((data) => events.data(session, data));
  child.onExit(({ exitCode }) => {
    if (current?.session === session) current = undefined;
    events.exit(session, exitCode);
  });
  return session;
}

export function writeTerminal(session: unknown, data: unknown): void {
  if (current && current.session === session && typeof data === "string") current.process.write(data);
}

export function resizeTerminal(session: unknown, cols: unknown, rows: unknown): void {
  if (current && current.session === session) current.process.resize(size(cols, 100), size(rows, 30));
}
