// One agent run per CLI: how it is started, what its JSON lines mean, and how it is stopped.
// The flags and line shapes were seen in real runs (docs/research.md §8, §9). Real limit
// messages have not been seen, so limit detection is best effort.
import { spawn } from "node:child_process";
import type { AgentCli } from "./models";
import type { Role } from "./roles";

export interface RunRequest {
  cli: AgentCli;
  model: string;
  effort: string;
  prompt: string;
  /** A saved CLI session to resume. */
  session?: string;
  cwd: string;
  /** A folder outside `cwd` the agent may use. */
  addDir?: string;
  role: Role;
}

export type AgentEvent = { kind: "command"; text: string } | { kind: "file"; path: string } | { kind: "message"; text: string };

export interface Outcome {
  /** Set only when the run finished with a final reply. */
  reply?: string;
  session?: string;
  limit?: { resetsAt?: number };
  error?: string;
  stopped?: boolean;
}

export interface Handle {
  done: Promise<Outcome>;
  stop(): Promise<void>;
}

const LIMIT = /usage limit|rate.?limit|limit reached|hit your (?:\w+ )?limit|quota|\b429\b/i;
const KILL_AFTER_MS = 2000;
const FILE_TOOLS = /^(write|edit|multiedit|notebookedit|patch|apply_patch)$/i;

/** The arguments and standard input for one run, with every permission granted. Test: test/agents.test.ts */
export function agentArgs(request: RunRequest): { args: string[]; stdin: string } {
  const { cli, model, effort, session, cwd, addDir, prompt } = request;
  if (cli === "claude") {
    const args = ["-p", "--output-format", "stream-json", "--verbose", "--model", model];
    if (effort) args.push("--effort", effort);
    if (addDir) args.push("--add-dir", addDir);
    args.push("--dangerously-skip-permissions", "--strict-mcp-config", "--disable-slash-commands");
    if (session) args.push("--resume", session);
    return { args, stdin: prompt };
  }
  if (cli === "codex") {
    const args = session ? ["exec", "resume"] : ["exec"];
    args.push("--json", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox", "-m", model);
    if (effort) args.push("-c", `model_reasoning_effort="${effort}"`);
    // `exec resume` takes neither: it runs in the folder it is started in.
    if (!session) args.push("-C", cwd, ...(addDir ? ["--add-dir", addDir] : []));
    if (session) args.push(session);
    return { args: [...args, "-"], stdin: prompt };
  }
  const args = ["run", "--format", "json", "--dir", cwd, "-m", model, "--auto"];
  if (effort) args.push("--variant", effort);
  if (session) args.push("--session", session);
  return { args: [...args, prompt], stdin: "" };
}

/** Turns one CLI's output lines into events and, at the end, an outcome. Test: test/agents.test.ts */
export function reader(cli: AgentCli, onEvent: (event: AgentEvent) => void) {
  let session: string | undefined;
  let reply: string | undefined;
  let last = "";
  let step: string[] = [];
  let error = "";
  let limit: { resetsAt?: number } | undefined;
  let resetsAt: number | undefined;

  /** Remembers a failure, and whether its words say it is a limit. */
  const failed = (message: unknown, status?: unknown) => {
    error = typeof message === "string" && message ? message : "The run failed";
    if (status === 429 || LIMIT.test(error)) limit = { ...(resetsAt ? { resetsAt } : {}) };
  };
  /** Records a text the agent wrote on the way. */
  const wrote = (text: string) => {
    last = text;
    onEvent({ kind: "message", text });
  };
  /** Records a tool call as a command or a changed file. */
  const used = (tool: string, input: any) => {
    const path = input?.file_path ?? input?.filePath ?? input?.path;
    if (typeof input?.command === "string") onEvent({ kind: "command", text: input.command });
    else if (FILE_TOOLS.test(tool) && typeof path === "string") onEvent({ kind: "file", path });
  };

  const read: Record<AgentCli, (e: any) => void> = {
    claude: (e) => {
      if (typeof e.session_id === "string") session = e.session_id;
      if (e.type === "rate_limit_event" && e.rate_limit_info?.status === "rejected") {
        resetsAt = e.rate_limit_info.resetsAt;
      }
      if (e.type === "assistant") {
        if (e.error === "rate_limit") failed("Rate limit", 429);
        for (const part of e.message?.content ?? []) {
          if (part.type === "text") wrote(part.text);
          if (part.type === "tool_use") used(part.name, part.input);
        }
      }
      if (e.type !== "result") return;
      if (e.subtype === "success" && !e.is_error && typeof e.result === "string") reply = e.result;
      else failed(e.result ?? e.subtype, e.api_error_status ?? (resetsAt ? 429 : undefined));
    },
    codex: (e) => {
      if (e.type === "thread.started") session = e.thread_id;
      const item = e.item;
      if (item?.type === "agent_message" && e.type === "item.completed") wrote(item.text);
      if (item?.type === "command_execution" && e.type === "item.started") used("command", item);
      if (item?.type === "file_change" && e.type === "item.completed") {
        for (const change of item.changes ?? []) onEvent({ kind: "file", path: change.path });
      }
      if (e.type === "turn.completed") reply = last;
      if (e.type === "turn.failed" || e.type === "error") failed(e.error?.message ?? e.message);
    },
    opencode: (e) => {
      if (typeof e.sessionID === "string") session = e.sessionID;
      if (e.type === "step_start") step = [];
      if (e.type === "text") {
        step.push(e.part?.text ?? "");
        wrote(e.part?.text ?? "");
      }
      if (e.type === "tool_use") used(e.part?.tool ?? "", e.part?.state?.input);
      if (e.type === "step_finish" && e.part?.reason !== "tool-calls") reply = step.join("\n");
      if (e.type === "error") failed(e.error?.data?.message ?? e.error?.name, e.error?.data?.statusCode);
    },
  };

  return {
    /** Takes one output line; anything that is not JSON is ignored. */
    line(text: string): void {
      let event: unknown;
      try {
        event = JSON.parse(text);
      } catch {
        return;
      }
      if (event && typeof event === "object") read[cli](event);
    },
    /** The outcome once the program has ended. */
    end(exit: number | null, stderr: string): Outcome {
      const id = session ? { session } : {};
      if (reply?.trim()) return { reply, ...id };
      if (!error && LIMIT.test(stderr)) failed(stderr.trim().split("\n").at(-1));
      return { ...id, ...(limit ? { limit } : {}), error: error || `Ended with code ${exit} and no reply` };
    },
  };
}

/**
 * Starts a CLI for one run. Side effects: starts a process with full permissions in `cwd`, in
 * its own process group; `stop` kills that group. Test: test/agents.test.ts
 */
export function runAgent(
  binary: string,
  env: Record<string, string>,
  request: RunRequest,
  onEvent: (event: AgentEvent) => void,
): Handle {
  const { args, stdin } = agentArgs(request);
  const parser = reader(request.cli, onEvent);
  let stopped = false;
  let rest = "";
  let stderr = "";
  const child = spawn(binary, args, { cwd: request.cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
  const kill = (signal: NodeJS.Signals) => {
    try {
      if (child.pid) process.kill(-child.pid, signal);
    } catch {
      // the whole group is already gone
    }
  };
  const done = new Promise<Outcome>((resolve) => {
    child.on("error", (error) => resolve({ error: error.message }));
    child.on("close", (code) => {
      if (rest) parser.line(rest);
      // After a stop, also end anything left in the group.
      if (stopped) kill("SIGKILL");
      resolve(stopped ? { stopped: true } : parser.end(code, stderr));
    });
  });
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop()!;
    for (const line of lines) parser.line(line);
  });
  // Only the end of stderr is kept, to recognize a limit; it is never saved.
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr = (stderr + chunk).slice(-4000)));
  child.stdin.on("error", () => {});
  child.stdin.end(stdin);
  return {
    done,
    stop: async () => {
      stopped = true;
      kill("SIGTERM");
      const timer = setTimeout(() => kill("SIGKILL"), KILL_AFTER_MS);
      await done;
      clearTimeout(timer);
    },
  };
}
