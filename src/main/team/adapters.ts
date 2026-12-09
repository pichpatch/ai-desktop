// One adapter per CLI: the arguments of a role run, and what its JSON event lines mean. The
// event shapes are from each CLI's documented output; limit messages have not been seen yet,
// so limit detection is best effort.
import type { Verdict } from "../clis";

export interface RunSpec {
  role: string;
  choice: ModelChoice;
  prompt: string;
  /** The CLI session to resume. */
  sessionId?: string;
  cwd: string;
  /** Folders outside the project that the agent may read and write. */
  extraDirs: string[];
}

export type Update =
  | { session: string }
  | { file: string }
  | { command: string }
  | { text: string; replace?: boolean }
  /** Tokens of this run, or with `total` of the whole session so far. */
  | { tokens: number; total?: boolean }
  /** The CLI says the turn ended well; the text is the reply, or "" for the text seen so far. */
  | { done: string }
  | { failed: string }
  | { limit: { resetsAt?: number } };

export const LIMIT = /rate[ _-]?limit|usage[ _-]?limit|quota|limit (reached|exceeded)|hit (your|the) .{0,20}limit|too many requests|\b429\b/i;

/**
 * The arguments and input of one role run, with all permissions (the owner's decision). Skills
 * and MCP servers are off for Claude; global instructions and hooks stay. Test: test/team-parse.test.ts
 */
export function commandFor(spec: RunSpec): { args: string[]; stdin: string } {
  const { cli, model, effort } = spec.choice;
  const addDirs = spec.extraDirs.flatMap((dir) => ["--add-dir", dir]);
  if (cli === "claude") {
    const args = ["-p", "--output-format", "stream-json", "--verbose", "--model", model];
    if (effort) args.push("--effort", effort);
    args.push("--disable-slash-commands", "--strict-mcp-config", ...addDirs, "--dangerously-skip-permissions");
    if (spec.sessionId) args.push("--resume", spec.sessionId);
    return { args, stdin: spec.prompt };
  }
  if (cli === "codex") {
    const options = ["--json", "-m", model, "--dangerously-bypass-approvals-and-sandbox", "--skip-git-repo-check"];
    if (effort) options.push("-c", `model_reasoning_effort="${effort}"`);
    // `resume` takes no -C or --add-dir: it runs in the project folder it is started in.
    const args = spec.sessionId
      ? ["exec", "resume", ...options, spec.sessionId, "-"]
      : ["exec", ...options, "-C", spec.cwd, ...addDirs, "-"];
    return { args, stdin: spec.prompt };
  }
  const args = ["run", "--format", "json", "--dir", spec.cwd, "-m", model, "--auto"];
  if (effort) args.push("--variant", effort);
  if (spec.sessionId) args.push("--session", spec.sessionId);
  // The prompt starts with words, never with "-".
  return { args: [...args, spec.prompt], stdin: "" };
}

/** An error message as a limit or a failure. Test: test/team-parse.test.ts */
function failure(message: unknown): Update {
  const text = typeof message === "string" ? message : JSON.stringify(message ?? "unknown error");
  return LIMIT.test(text) ? { limit: {} } : { failed: text.slice(0, 500) };
}

const WRITES = ["Edit", "Write", "NotebookEdit", "edit", "write", "patch"];

/** What a tool call changes or runs, if anything. Test: test/team-parse.test.ts */
function tool(name: string, input: any): Update[] {
  const file = input?.file_path ?? input?.filePath;
  if (typeof input?.command === "string") return [{ command: input.command }];
  return WRITES.includes(name) && typeof file === "string" ? [{ file }] : [];
}

/** The sum of the token counts a CLI reports, as one update; nothing when it reports none. Test: test/team-parse.test.ts */
function spent(counts: unknown[], total?: boolean): Update[] {
  const numbers = counts.filter((n): n is number => typeof n === "number");
  return numbers.length ? [{ tokens: numbers.reduce((a, b) => a + b, 0), ...(total ? { total } : {}) }] : [];
}

/** Test: test/team-parse.test.ts */
function claudeEvent(event: any): Update[] {
  if (event.type === "system") return typeof event.session_id === "string" ? [{ session: event.session_id }] : [];
  if (event.type === "rate_limit_event") {
    const info = event.rate_limit_info ?? event;
    const rejected = [info, ...Object.values(info)].find((v: any) => v?.status === "rejected") as any;
    if (!rejected) return [];
    return [{ limit: typeof rejected.resetsAt === "number" ? { resetsAt: rejected.resetsAt } : {} }];
  }
  if (event.type === "assistant") {
    if (event.error === "rate_limit") return [{ limit: {} }];
    return (event.message?.content ?? []).flatMap((part: any) => {
      if (part?.type === "tool_use") return tool(part.name, part.input);
      return part?.type === "text" ? [{ text: part.text, replace: true }] : [];
    });
  }
  if (event.type !== "result") return [];
  const u = event.usage;
  const used = spent([u?.input_tokens, u?.cache_creation_input_tokens, u?.cache_read_input_tokens, u?.output_tokens]);
  if (event.is_error || event.subtype !== "success") return [...used, failure(event.result ?? event.errors ?? event.subtype)];
  return [...used, { done: String(event.result ?? "") }];
}

/** Test: test/team-parse.test.ts */
function codexEvent(event: any): Update[] {
  const item = event.item;
  if (event.type === "thread.started") return [{ session: String(event.thread_id) }];
  if (event.type === "item.started" && item?.type === "command_execution") return [{ command: String(item.command) }];
  if (event.type === "item.completed" && item?.type === "file_change") {
    return (item.changes ?? []).map((change: any) => ({ file: String(change.path) }));
  }
  if (event.type === "item.completed" && item?.type === "agent_message") return [{ text: String(item.text), replace: true }];
  // Codex counts a resumed session from its start.
  if (event.type === "turn.completed") return [...spent([event.usage?.input_tokens, event.usage?.output_tokens], true), { done: "" }];
  if (event.type === "turn.failed") return [failure(event.error?.message)];
  return event.type === "error" ? [failure(event.message)] : [];
}

/** Test: test/team-parse.test.ts */
function opencodeEvent(event: any): Update[] {
  const session: Update[] = typeof event.sessionID === "string" ? [{ session: event.sessionID }] : [];
  const part = event.part;
  if (event.type === "step_finish") {
    const t = part?.tokens;
    return [...session, ...spent([t?.input, t?.output, t?.reasoning, t?.cache?.read, t?.cache?.write])];
  }
  if (event.type === "text") return [...session, { text: String(part?.text ?? "") }];
  // The reply is what is said after the last tool.
  if (event.type === "tool_use") return [...session, { text: "", replace: true }, ...tool(part?.tool, part?.state?.input)];
  if (event.type === "error") {
    const error = event.error;
    return [...session, failure(error?.data?.statusCode === 429 ? "429" : (error?.data?.message ?? error?.name))];
  }
  return session;
}

/** What one JSON line of a run means; unknown lines mean nothing. Test: test/team-parse.test.ts */
export function readEvent(cli: AgentCli, event: unknown): Update[] {
  if (!event || typeof event !== "object") return [];
  if (cli === "claude") return claudeEvent(event);
  return cli === "codex" ? codexEvent(event) : opencodeEvent(event);
}

/**
 * Whether runs on this model are paid per use. `verdict` is the CLI's login status; OpenCode
 * lists "api" for its own subscription too, so each provider has its own rule. Test: test/team-parse.test.ts
 */
export function isPayAsYouGo(choice: ModelChoice, verdict: Verdict | undefined): boolean {
  const detail = verdict?.detail ?? "";
  if (choice.cli === "claude") return detail !== "" && !detail.startsWith("claude.ai");
  if (choice.cli === "codex") return detail === "API key";
  const provider = choice.model.split("/")[0];
  if (provider === "opencode-go") return false;
  if (provider === "opencode") return !choice.model.endsWith("-free");
  return !verdict?.subscriptions?.includes(provider);
}
