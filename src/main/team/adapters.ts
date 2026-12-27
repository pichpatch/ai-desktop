// One adapter per CLI: the arguments of a role run, and what its JSON event lines mean. The
// event shapes are from each CLI's documented output; limit messages have not been seen yet,
// so limit detection is best effort.
import { randomUUID } from "node:crypto";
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
  /** Resume `sessionId` into a new session instead of continuing it (a topic's fork). Claude only. */
  fork?: boolean;
  /** Slash commands stay on, so `/compact` works. */
  slash?: boolean;
  /** A consultant: it may read and search, never change anything. */
  readOnly?: boolean;
  /** The team tools (ask, done, outcome) this run may use. */
  team?: TeamTools;
  /** The role's sub-agents; `file` is the Codex config file of one. */
  agents?: (SubAgent & { file?: string })[];
  /** Where the reply will be shown: a thread, or the role's private chat. The CLI is not told. */
  thread?: number;
  /** OpenCode only: the installed one is version 2 or later. */
  opencode2?: boolean;
  dm?: string;
}

export interface TeamTools {
  /** The program that serves the tools: the app itself run as node. */
  command: string;
  /** Its script. */
  script: string;
  socket: string;
  token: string;
}

export type Update =
  | { session: string }
  | { file: string }
  | { command: string }
  | { text: string; replace?: boolean }
  /** A piece of a reply while it is written; `start` begins a new one. */
  | { delta: string; start?: boolean }
  /** The reply in progress, whole; the runner makes it from the pieces. */
  | { live: string }
  /** Tokens of this run, or with `total` of the whole session so far; `read` in, `write` out. */
  | { tokens: number; read?: number; write?: number; total?: boolean }
  /** The size of the context at the last request, in tokens. */
  | { context: number }
  /** The context window of each model the run used, as the CLI says. */
  | { windows: Record<string, number> }
  /** The CLI compacted the session: tokens before and after. */
  | { compacted: { pre: number; post: number } }
  /** The CLI says the turn ended well; the text is the reply, or "" for the text seen so far. */
  | { done: string }
  | { failed: string }
  | { limit: { resetsAt?: number } };

export const LIMIT = /rate[ _-]?limit|usage[ _-]?limit|quota|limit (reached|exceeded)|hit (your|the) .{0,20}limit|too many requests|\b429\b/i;

/** Windows allows 32,767 characters for a whole command line, so there a long prompt goes in as input. */
const LONG = (prompt: string): boolean => process.platform === "win32" && prompt.length > 16_000;

/** What a consulted agy may not do. Reading stays allowed. */
const AGY_CONSULTANT = JSON.stringify({
  permissions: { deny: ["write_file(*)", "command(*)", "unsandboxed(*)", "mcp(*)", "execute_url(*)"] },
});

/**
 * A consulted OpenCode's own agent, which may read and nothing else: whatever is not named is
 * refused, MCP and custom tools with it. Its name is new each run, so no project config can have
 * set rules for it. Test: test/team-parse.test.ts
 */
function opencodeConsultant(folders: string[]): { name: string; config: string } {
  const name = `ai-desktop-consultant-${randomUUID()}`;
  const permission = {
    "*": "deny",
    read: { "*": "allow", "*.env": "deny", "*.env.*": "deny", "*.env.example": "allow" },
    // Its rules match the pattern searched for, not the file, so it would print a `.env`.
    grep: "deny",
    glob: "allow",
    list: "allow",
    external_directory: { "*": "deny", ...Object.fromEntries(folders.map((folder) => [`${folder}/*`, "allow"])) },
  };
  return { name, config: JSON.stringify({ agent: { [name]: { mode: "primary", permission } } }) };
}

/**
 * The arguments and input of one role run, with all permissions (the owner's decision). Skills
 * and MCP servers are off for Claude; global instructions and hooks stay. Test: test/team-parse.test.ts
 */
export function commandFor(spec: RunSpec): { args: string[]; stdin: string; env?: Record<string, string> } {
  const { cli, model, effort } = spec.choice;
  const addDirs = spec.extraDirs.flatMap((dir) => ["--add-dir", dir]);
  // A consultant starts no helpers. A helper keeps the role's model unless its own is of this CLI.
  const agents = spec.readOnly ? [] : (spec.agents ?? []);
  const own = (agent: SubAgent) => (agent.model?.cli === cli ? { model: agent.model.model } : {});
  if (cli === "claude") {
    const args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--model", model];
    if (effort) args.push("--effort", effort);
    if (!spec.slash) args.push("--disable-slash-commands");
    args.push("--strict-mcp-config");
    if (spec.team) args.push(`--mcp-config=${JSON.stringify(claudeMcp(spec.team))}`);
    if (spec.readOnly) args.push("--disallowedTools=Edit,Write,MultiEdit,NotebookEdit,Bash,Task,Agent");
    if (agents.length) args.push("--agents", JSON.stringify(Object.fromEntries(agents.map((a) => [a.name, { description: a.when, prompt: a.prompt, ...own(a) }]))));
    args.push(...addDirs, "--dangerously-skip-permissions");
    if (spec.sessionId) args.push("--resume", spec.sessionId);
    if (spec.sessionId && spec.fork) args.push("--fork-session");
    return { args, stdin: spec.prompt };
  }
  if (cli === "codex") {
    const power = spec.readOnly ? ["-s", "read-only"] : ["--dangerously-bypass-approvals-and-sandbox"];
    const options = ["--json", "-m", model, ...power, "--skip-git-repo-check"];
    if (effort) options.push("-c", `model_reasoning_effort="${effort}"`);
    if (spec.team) options.push(...codexMcp(spec.team));
    for (const a of agents) {
      if (a.file) options.push("-c", `agents.${a.name}.description=${JSON.stringify(a.when)}`, "-c", `agents.${a.name}.config_file=${JSON.stringify(a.file)}`);
    }
    // `resume` takes no -C or --add-dir: it runs in the project folder it is started in.
    const args = spec.sessionId
      ? ["exec", "resume", ...options, spec.sessionId, "-"]
      : ["exec", ...options, "-C", spec.cwd, ...addDirs, "-"];
    return { args, stdin: spec.prompt };
  }
  if (cli === "agy") {
    // The prompt starts with words, never with "-". A long one goes in as input on Windows, as below.
    const long = LONG(spec.prompt);
    const args = [...(long ? ["--input-format", "stream-json"] : ["-p", spec.prompt]), "--output-format", "stream-json", "--model", model, "--disable-slash-commands", ...addDirs];
    if (effort) args.push("--effort", effort);
    // A consultant is refused writing and running by rules of this run only; `--settings` is never
    // saved. Without them it did both in real runs, with and without `--sandbox`.
    if (spec.readOnly) args.push("--sandbox", "--settings", AGY_CONSULTANT);
    else args.push("--dangerously-skip-permissions");
    if (spec.sessionId) args.push("--conversation", spec.sessionId);
    return { args, stdin: long ? `${JSON.stringify({ event: "user", message: { role: "user", content: spec.prompt } })}\n` : "" };
  }
  // OpenCode 2 works in the folder it is started in. Without --standalone its shared background
  // server would do the work: without this run's rules and key, and still going after a Stop.
  const args = spec.opencode2
    ? ["run", "--standalone", "--format", "json", "-m", effort ? `${model}#${effort}` : model, "--auto"]
    : ["run", "--format", "json", "--dir", spec.cwd, "-m", model, "--auto", ...(effort ? ["--variant", effort] : [])];
  if (spec.sessionId) args.push("--session", spec.sessionId);
  const consultant = spec.readOnly ? opencodeConsultant(spec.extraDirs) : undefined;
  if (consultant) args.push("--agent", consultant.name);
  // The prompt starts with words, never with "-".
  const helpers = agents.length
    ? JSON.stringify({ agent: Object.fromEntries(agents.map((a) => [a.name, { mode: "subagent", description: a.when, prompt: a.prompt, ...own(a) }])) })
    : undefined;
  const config = consultant?.config ?? helpers;
  const long = LONG(spec.prompt);
  return { args: long ? args : [...args, spec.prompt], stdin: long ? spec.prompt : "", env: config ? { OPENCODE_CONFIG_CONTENT: config } : undefined };
}

/** The MCP server entry of the team tools for Claude's `--mcp-config`. Test: test/team-parse.test.ts */
export function claudeMcp(team: TeamTools): object {
  return {
    mcpServers: {
      team: { command: team.command, args: [team.script], env: { TEAM_SOCKET: team.socket, TEAM_TOKEN: team.token, ELECTRON_RUN_AS_NODE: "1" } },
    },
  };
}

/** The same for Codex, as `-c` overrides (TOML values). Test: test/team-parse.test.ts */
export function codexMcp(team: TeamTools): string[] {
  const toml = (text: string) => JSON.stringify(text);
  return [
    "-c",
    `mcp_servers.team.command=${toml(team.command)}`,
    "-c",
    // The team tools are the app's own; a read-only consultant must still be able to call them.
    'mcp_servers.team.default_tools_approval_mode="approve"',
    "-c",
    `mcp_servers.team.args=[${toml(team.script)}]`,
    "-c",
    `mcp_servers.team.env={TEAM_SOCKET=${toml(team.socket)},TEAM_TOKEN=${toml(team.token)},ELECTRON_RUN_AS_NODE="1"}`,
  ];
}

/** An error message as a limit or a failure. Test: test/team-parse.test.ts */
function failure(message: unknown): Update {
  const text = typeof message === "string" ? message : JSON.stringify(message ?? "unknown error");
  return LIMIT.test(text) ? { limit: {} } : { failed: text.slice(0, 500) };
}

const WRITES = ["Edit", "Write", "NotebookEdit", "edit", "write", "patch"];

/** What a tool call changes or runs, if anything. Test: test/team-parse.test.ts */
function tool(name: string, input: any): Update[] {
  const file = input?.file_path ?? input?.filePath ?? input?.path;
  if (typeof input?.command === "string") return [{ command: input.command }];
  return WRITES.includes(name) && typeof file === "string" ? [{ file }] : [];
}

/** The sum of the token counts a CLI reports, as one update; nothing when it reports none. Test: test/team-parse.test.ts */
function spent(into: unknown[], out: unknown[], total?: boolean): Update[] {
  const numbers = (counts: unknown[]) => counts.filter((n): n is number => typeof n === "number");
  const sum = (counts: unknown[]) => numbers(counts).reduce((a, b) => a + b, 0);
  if (!numbers([...into, ...out]).length) return [];
  return [{ tokens: sum(into) + sum(out), read: sum(into), write: sum(out), ...(total ? { total } : {}) }];
}

/** Test: test/team-parse.test.ts */
function claudeEvent(event: any): Update[] {
  if (event.type === "system" && event.subtype === "compact_boundary") {
    const m = event.compact_metadata;
    const session: Update[] = typeof event.session_id === "string" ? [{ session: event.session_id }] : [];
    return typeof m?.post_tokens === "number" ? [...session, { compacted: { pre: Number(m.pre_tokens) || 0, post: m.post_tokens } }] : session;
  }
  if (event.type === "system") return typeof event.session_id === "string" ? [{ session: event.session_id }] : [];
  if (event.type === "rate_limit_event") {
    const info = event.rate_limit_info ?? event;
    const rejected = [info, ...Object.values(info)].find((v: any) => v?.status === "rejected") as any;
    if (!rejected) return [];
    return [{ limit: typeof rejected.resetsAt === "number" ? { resetsAt: rejected.resetsAt } : {} }];
  }
  if (event.type === "stream_event") {
    // A helper agent's own words are not the role's reply.
    if (event.parent_tool_use_id) return [];
    const piece = event.event;
    if (piece?.type === "content_block_start" && piece.content_block?.type === "text") return [{ delta: "", start: true }];
    return piece?.type === "content_block_delta" && piece.delta?.type === "text_delta" ? [{ delta: String(piece.delta.text) }] : [];
  }
  if (event.type === "assistant") {
    if (event.error === "rate_limit") return [{ limit: {} }];
    const u = event.message?.usage;
    // A helper agent's context is not the role's.
    const context = spent(event.parent_tool_use_id ? [] : [u?.input_tokens, u?.cache_creation_input_tokens, u?.cache_read_input_tokens], []).map((x) => ({ context: (x as { tokens: number }).tokens }));
    const parts = (event.message?.content ?? []).flatMap((part: any): Update[] => {
      if (part?.type === "tool_use") return tool(part.name, part.input);
      return part?.type === "text" ? [{ text: part.text, replace: true }] : [];
    });
    return [...context, ...parts];
  }
  if (event.type !== "result") return [];
  const u = event.usage;
  const used = spent([u?.input_tokens, u?.cache_creation_input_tokens, u?.cache_read_input_tokens], [u?.output_tokens]);
  const sizes = Object.entries(event.modelUsage ?? {}).flatMap(([model, m]: [string, any]) => (m?.contextWindow > 0 ? [[model, Number(m.contextWindow)]] : []));
  if (sizes.length) used.push({ windows: Object.fromEntries(sizes) });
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
  if (event.type === "turn.completed") return [...spent([event.usage?.input_tokens], [event.usage?.output_tokens], true), { done: "" }];
  if (event.type === "turn.failed") return [failure(event.error?.message)];
  return event.type === "error" ? [failure(event.message)] : [];
}

/** Test: test/team-parse.test.ts */
function opencodeEvent(event: any): Update[] {
  const session: Update[] = typeof event.sessionID === "string" ? [{ session: event.sessionID }] : [];
  const part = event.part;
  if (event.type === "step_finish") {
    const t = part?.tokens;
    return [...session, ...spent([t?.input, t?.cache?.read, t?.cache?.write], [t?.output, t?.reasoning])];
  }
  if (event.type === "text") return [...session, { text: String(part?.text ?? "") }];
  // The reply is what is said after the last tool.
  if (event.type === "tool_use") return [...session, { text: "", replace: true }, ...tool(part?.tool, part?.state?.input)];
  if (event.type === "error") {
    const error = event.error;
    return [...session, failure((error?.data?.statusCode ?? error?.status) === 429 ? "429" : (error?.data?.message ?? error?.message ?? error?.name))];
  }
  return session;
}

/** agy's stream, as 1.5.27 and 1.6.4 print it. Test: test/team-agy.test.ts */
function agyEvent(event: any): Update[] {
  if (event.event === "init") return typeof event.conversation_id === "string" ? [{ session: event.conversation_id }] : [];
  if (event.event === "step_update") {
    const step = event.step_update;
    if (step?.step_type === "agent_response") {
      const u = step.usage;
      // What the last request read is the size of the context.
      const context = spent([u?.input_tokens, u?.cache_read_tokens], []).map((x) => ({ context: (x as { tokens: number }).tokens }));
      return [...(typeof step.text_delta === "string" ? [{ text: step.text_delta }] : []), ...context];
    }
    // Recorded when it starts, as for Codex, so a cut-off run still names it.
    if (step?.step_type !== "tool" || step.state !== "ACTIVE") return [];
    const input = step.tool_info?.parameters;
    const earlier: Update = { text: "", replace: true };
    if (typeof input?.CommandLine === "string") return [earlier, { command: input.CommandLine }];
    return /^(write|edit)_file$/.test(step.tool_name) && typeof input?.Path === "string" ? [earlier, { file: input.Path }] : [earlier];
  }
  if (event.event !== "result") return [];
  const result = event.result;
  const u = result?.usage;
  // The counts are of the whole conversation so far.
  const used = spent([u?.input_tokens, u?.cache_read_tokens], [u?.output_tokens], true);
  if (result?.status !== "SUCCESS") return [...used, failure(result?.error?.message ?? result?.error ?? result?.status)];
  const reply = String(result.response ?? "");
  // A refused tool can end the turn with nothing said; say which one instead of "no reply".
  const denied = (Array.isArray(result.denied_actions) ? result.denied_actions : []).map((d: any) => String(d?.display_name ?? d?.action));
  const why: Update[] = !reply.trim() && denied.length ? [{ failed: `agy was not allowed to: ${denied.join(", ")}`.slice(0, 500) }] : [];
  return [...used, ...why, { done: reply }];
}

/** The model ids in the output of `agy models`. Test: test/team-agy.test.ts */
export function parseAgyModels(output: string): string[] {
  return output.split("\n").flatMap((line) => {
    const found = /^([A-Za-z0-9][A-Za-z0-9._/:-]{0,99})(?:\t| {2,})\S/.exec(line);
    return found ? [found[1]] : [];
  });
}

/** What one JSON line of a run means; unknown lines mean nothing. Test: test/team-parse.test.ts */
export function readEvent(cli: AgentCli, event: unknown): Update[] {
  if (!event || typeof event !== "object") return [];
  if (cli === "claude") return claudeEvent(event);
  if (cli === "agy") return agyEvent(event);
  return cli === "codex" ? codexEvent(event) : opencodeEvent(event);
}

/**
 * Whether runs on this model are paid per use. `verdict` is the CLI's login status; OpenCode
 * lists "api" for its own subscription too, so each provider has its own rule. Test: test/team-parse.test.ts
 */
export function isPayAsYouGo(choice: ModelChoice, verdict: Verdict | undefined): boolean {
  if (choice.account) return true;
  // agy signs in with a plan; a key reaches it only through an account.
  if (choice.cli === "agy") return false;
  const detail = verdict?.detail ?? "";
  if (choice.cli === "claude") return detail !== "" && !detail.startsWith("claude.ai");
  if (choice.cli === "codex") return detail === "API key";
  const provider = choice.model.split("/")[0];
  if (provider === "opencode-go") return false;
  if (provider === "opencode") return !choice.model.endsWith("-free");
  return !verdict?.subscriptions?.includes(provider);
}
