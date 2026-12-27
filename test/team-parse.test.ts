// Reading what the owner types, what agents reply and what each CLI prints.
import { describe, expect, it } from "vitest";
import { commandFor, isPayAsYouGo, readEvent, type RunSpec } from "../src/main/team/adapters";
import { parseOpencode } from "../src/main/clis";
import { agentRequests, ownerTargets } from "../src/main/team/mentions";
import { yesOrNo } from "../src/main/team/endings";

describe("mentions", () => {
  it("reads the roles at the start of your message only", () => {
    expect(ownerTargets("@dev @qa look")).toEqual({ roles: ["dev", "qa"], unknown: [] });
    expect(ownerTargets("@dev: look")).toEqual({ roles: ["dev"], unknown: [] });
    expect(ownerTargets("ask @qa later")).toEqual({ roles: [], unknown: [] });
    expect(ownerTargets("@pentest go")).toEqual({ roles: [], unknown: ["pentest"] });
  });

  it("reads requests only from the end of a reply", () => {
    expect(agentRequests("Done.\n\n@dev: build it\n@qa: verify it")).toEqual([
      { role: "dev", request: "build it" },
      { role: "qa", request: "verify it" },
    ]);
    expect(agentRequests("@dev: first\n\n@qa: second\nwith detail")).toEqual([
      { role: "dev", request: "first" },
      { role: "qa", request: "second\nwith detail" },
    ]);
    expect(agentRequests("I will ask dev.\n@dev: build it")).toEqual([{ role: "dev", request: "build it" }]);
    expect(agentRequests("@dev: quoted from a file\n\nThat is what the file says.")).toEqual([]);
    expect(agentRequests("Example:\n\n```\n@dev: not a request\n```")).toEqual([]);
  });

  it("looks past the other endings the app reads", () => {
    expect(agentRequests("@dev: fix it\n\nVerdict: concerns\nPR: #4")).toEqual([{ role: "dev", request: "fix it" }]);
  });
});

const spec = (cli: AgentCli, extra: Partial<RunSpec> = {}): RunSpec => ({
  role: "dev",
  choice: { cli, model: "m", effort: "high" },
  prompt: "PROMPT",
  cwd: "/p",
  extraDirs: ["/s"],
  ...extra,
});

describe("commands", () => {
  it("runs each CLI with full permissions, its model and the extra folders", () => {
    const claude = commandFor(spec("claude", { sessionId: "id-1" }));
    expect(claude.stdin).toBe("PROMPT");
    expect(claude.args.join(" ")).toContain("--model m --effort high");
    expect(claude.args).toEqual(expect.arrayContaining(["--dangerously-skip-permissions", "--disable-slash-commands", "--resume", "id-1"]));
    const codex = commandFor(spec("codex"));
    expect(codex.args).toEqual(expect.arrayContaining(["exec", "--json", "--dangerously-bypass-approvals-and-sandbox", "--skip-git-repo-check"]));
    expect(codex.args.at(-1)).toBe("-");
    const resumed = commandFor(spec("codex", { sessionId: "t1" }));
    expect(resumed.args.slice(0, 2)).toEqual(["exec", "resume"]);
    expect(resumed.args.slice(-2)).toEqual(["t1", "-"]);
    const opencode = commandFor(spec("opencode", { choice: { cli: "opencode", model: "a/b", effort: "" } }));
    expect(opencode.args).not.toContain("--variant");
    expect(opencode.args.at(-1)).toBe("PROMPT");
  });

  it("gives each version of OpenCode the options it knows", () => {
    const choice = { cli: "opencode" as const, model: "a/b", effort: "high" };
    const one = commandFor(spec("opencode", { choice })).args.join(" ");
    expect(one).toMatch(/--dir \S+ -m a\/b --auto --variant high/);
    const two = commandFor(spec("opencode", { choice, opencode2: true })).args;
    expect(two).toEqual(expect.arrayContaining(["--standalone", "a/b#high"]));
    for (const gone of ["--dir", "--variant"]) expect(two).not.toContain(gone);
  });
});

describe("fork, consultant, compaction and the team tools", () => {
  const team = { command: "/app/node", script: "/app/mcp-server.js", socket: "/tmp/a.sock", token: "tok" };

  it("forks a Claude session, keeps slash commands for /compact, and limits a consultant", () => {
    const fork = commandFor(spec("claude", { sessionId: "id-1", fork: true }));
    expect(fork.args).toEqual(expect.arrayContaining(["--resume", "id-1", "--fork-session"]));
    expect(commandFor(spec("claude", { sessionId: "id-1" })).args).not.toContain("--fork-session");
    expect(commandFor(spec("claude", { fork: true })).args).not.toContain("--fork-session");
    expect(commandFor(spec("claude", { slash: true })).args).not.toContain("--disable-slash-commands");
    expect(commandFor(spec("claude", { readOnly: true })).args).toContain("--disallowedTools=Edit,Write,MultiEdit,NotebookEdit,Bash,Task,Agent");
    expect(commandFor(spec("claude")).args.join(" ")).not.toContain("disallowedTools");
  });

  it("makes a Codex consultant read-only", () => {
    const args = commandFor(spec("codex", { readOnly: true })).args;
    expect(args).toEqual(expect.arrayContaining(["-s", "read-only"]));
    expect(args).not.toContain("--dangerously-bypass-approvals-and-sandbox");
  });

  it("gives each CLI the team tools server, with the socket and token in its environment", () => {
    const mcp = commandFor(spec("claude", { team })).args.find((a) => a.startsWith("--mcp-config="))!;
    expect(JSON.parse(mcp.slice("--mcp-config=".length))).toEqual({
      mcpServers: { team: { command: "/app/node", args: ["/app/mcp-server.js"], env: { TEAM_SOCKET: "/tmp/a.sock", TEAM_TOKEN: "tok", ELECTRON_RUN_AS_NODE: "1" } } },
    });
    expect(commandFor(spec("claude")).args.some((a) => a.startsWith("--mcp-config"))).toBe(false);
    const codex = commandFor(spec("codex", { team })).args;
    expect(codex).toContain('mcp_servers.team.command="/app/node"');
    expect(codex).toContain('mcp_servers.team.args=["/app/mcp-server.js"]');
    expect(codex).toContain('mcp_servers.team.env={TEAM_SOCKET="/tmp/a.sock",TEAM_TOKEN="tok",ELECTRON_RUN_AS_NODE="1"}');
  });
});

describe("events", () => {
  it("reads the context size and a compaction from claude", () => {
    const usage = { input_tokens: 3, cache_creation_input_tokens: 7, cache_read_input_tokens: 90 };
    expect(readEvent("claude", { type: "assistant", message: { usage, content: [{ type: "text", text: "x" }] } })).toEqual([
      { context: 100 },
      { text: "x", replace: true },
    ]);
    const boundary = { type: "system", subtype: "compact_boundary", session_id: "s", compact_metadata: { pre_tokens: 50, post_tokens: 10 } };
    expect(readEvent("claude", boundary)).toEqual([{ session: "s" }, { compacted: { pre: 50, post: 10 } }]);
  });

  it("reads claude", () => {
    expect(readEvent("claude", { type: "system", subtype: "init", session_id: "s1" })).toEqual([{ session: "s1" }]);
    const tools = [
      { type: "tool_use", name: "Edit", input: { file_path: "/p/a.ts" } },
      { type: "tool_use", name: "Bash", input: { command: "ls" } },
    ];
    expect(readEvent("claude", { type: "assistant", message: { content: tools } })).toEqual([{ file: "/p/a.ts" }, { command: "ls" }]);
    expect(readEvent("claude", { type: "result", subtype: "success", result: "done" })).toEqual([{ done: "done" }]);
    const limited = { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 123 } };
    expect(readEvent("claude", limited)).toEqual([{ limit: { resetsAt: 123 } }]);
    expect(readEvent("claude", { type: "rate_limit_event", rate_limit_info: { status: "allowed" } })).toEqual([]);
    const failed = { type: "result", subtype: "success", is_error: true, result: "You've hit your usage limit" };
    expect(readEvent("claude", failed)).toEqual([{ limit: {} }]);
  });

  it("reads codex", () => {
    expect(readEvent("codex", { type: "thread.started", thread_id: "t" })).toEqual([{ session: "t" }]);
    const command = { type: "item.started", item: { type: "command_execution", command: "ls" } };
    expect(readEvent("codex", command)).toEqual([{ command: "ls" }]);
    const change = { type: "item.completed", item: { type: "file_change", changes: [{ path: "a" }] } };
    expect(readEvent("codex", change)).toEqual([{ file: "a" }]);
    const message = { type: "item.completed", item: { type: "agent_message", text: "hi" } };
    expect(readEvent("codex", message)).toEqual([{ text: "hi", replace: true }]);
    expect(readEvent("codex", { type: "turn.completed" })).toEqual([{ done: "" }]);
    expect(readEvent("codex", { type: "turn.failed", error: { message: "Rate limit reached" } })).toEqual([{ limit: {} }]);
    expect(readEvent("codex", { type: "error", message: "broken" })).toEqual([{ failed: "broken" }]);
  });

  it("reads opencode", () => {
    const text = { type: "text", sessionID: "o", part: { text: "hi" } };
    expect(readEvent("opencode", text)).toEqual([{ session: "o" }, { text: "hi" }]);
    const tool = { type: "tool_use", part: { tool: "bash", state: { input: { command: "ls" } } } };
    expect(readEvent("opencode", tool)).toEqual([{ text: "", replace: true }, { command: "ls" }]);
    const error = { type: "error", error: { name: "APIError", data: { message: "quota exceeded", statusCode: 429 } } };
    expect(readEvent("opencode", error)).toEqual([{ limit: {} }]);
    // As version 2.0.20 prints them.
    const write = { type: "tool_use", part: { tool: "write", state: { input: { path: "/p/a.txt", content: "x" } } } };
    expect(readEvent("opencode", write)).toEqual([{ text: "", replace: true }, { file: "/p/a.txt" }]);
    expect(readEvent("opencode", { type: "error", error: { type: "provider.quota", message: "no more", status: 429 } })).toEqual([{ limit: {} }]);
    expect(readEvent("opencode", { type: "error", error: { type: "unknown", message: "broken" } })).toEqual([{ failed: "broken" }]);
  });

  it("ignores lines it does not know", () => {
    expect(readEvent("claude", null)).toEqual([]);
    expect(readEvent("codex", { type: "item.completed" })).toEqual([]);
  });
});

describe("pay-as-you-go (AC-27)", () => {
  const oauth = parseOpencode("●  OpenAI oauth\n●  Anthropic api\n●  OpenCode Go api\n└  3 credentials\n", 0);

  it("tells a subscription from an API key for each CLI", () => {
    const opencode = (model: string) => isPayAsYouGo({ cli: "opencode", model, effort: "" }, oauth);
    expect(opencode("opencode-go/deepseek-v4.1-flash")).toBe(false);
    expect(opencode("openai/gpt-6.3-astra")).toBe(false);
    expect(opencode("anthropic/claude-sonnet-5-5")).toBe(true);
    expect(opencode("opencode/deepseek-v4.1-flash-free")).toBe(false);
    expect(opencode("opencode/gpt-6")).toBe(true);
    const claude = { cli: "claude" as const, model: "m", effort: "" };
    expect(isPayAsYouGo(claude, { state: "logged-in", detail: "claude.ai · max" })).toBe(false);
    expect(isPayAsYouGo(claude, { state: "logged-in", detail: "console" })).toBe(true);
    const codex = { cli: "codex" as const, model: "m", effort: "" };
    expect(isPayAsYouGo(codex, { state: "logged-in", detail: "API key" })).toBe(true);
    expect(isPayAsYouGo(codex, undefined)).toBe(false);
  });
});

it("refuses a consulted OpenCode writing and running", () => {
  const spec = { role: "qa", choice: { cli: "opencode" as const, model: "m", effort: "" }, cwd: "/p", extraDirs: [], prompt: "hi" };
  const asked = commandFor({ ...spec, readOnly: true });
  const name = asked.args[asked.args.indexOf("--agent") + 1];
  expect(name).toMatch(/^ai-desktop-consultant-/);
  expect(commandFor({ ...spec, readOnly: true }).args).not.toContain(name);
  const agent = JSON.parse(asked.env!.OPENCODE_CONFIG_CONTENT).agent[name];
  expect(Object.keys(agent.permission)[0]).toBe("*");
  expect(agent.permission["*"]).toBe("deny");
  expect(agent.permission.grep).toBe("deny");
  expect(commandFor(spec).env).toBeUndefined();
});

describe("yesOrNo", () => {
  it.each([
    ["Fine.\nyes", true],
    ["Fine.\n**No.**", false],
    ["Yes, it does", true],
    ["no", false],
    ["Maybe, it depends.", undefined],
    ["", undefined],
  ])("reads %j as %s", (reply, answer) => expect(yesOrNo(reply as string)).toBe(answer));
});
