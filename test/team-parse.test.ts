// Reading what the owner types, what agents reply and what each CLI prints.
import { describe, expect, it } from "vitest";
import { commandFor, isPayAsYouGo, readEvent, type RunSpec } from "../src/main/team/adapters";
import { parseOpencode } from "../src/main/clis";
import { agentRequests, ownerTargets } from "../src/main/team/mentions";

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
});

describe("events", () => {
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
    expect(opencode("openai/gpt-6.2-astra")).toBe(false);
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
