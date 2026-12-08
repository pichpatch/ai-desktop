import { chmodSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { agentArgs, reader, runAgent, type AgentEvent, type RunRequest } from "../src/main/agents";
import { put, temp } from "./helpers";

const base: RunRequest = { cli: "claude", model: "claude-sonnet-5-5", effort: "medium", prompt: "hi", cwd: "/work", addDir: "/data", role: "dev" };

/** Feeds event objects to one CLI's reader. */
function read(cli: RunRequest["cli"], lines: object[], exit = 0) {
  const events: AgentEvent[] = [];
  const parser = reader(cli, (event) => events.push(event));
  for (const line of lines) parser.line(JSON.stringify(line));
  return { events, outcome: parser.end(exit, "") };
}

describe("how each CLI is started", () => {
  it("runs claude with all permissions, no MCP and no slash commands", () => {
    const { args, stdin } = agentArgs(base);
    expect(args).toEqual(expect.arrayContaining(["-p", "--dangerously-skip-permissions", "--strict-mcp-config", "--disable-slash-commands"]));
    expect(args).not.toContain("--resume");
    expect(stdin).toBe("hi");
    expect(agentArgs({ ...base, session: "abc" }).args.join(" ")).toContain("--resume abc");
  });

  it("resumes codex without -C or --add-dir", () => {
    const codex = { ...base, cli: "codex" as const, model: "gpt-6.2-astra" };
    expect(agentArgs(codex).args).toContain("--add-dir");
    const resumed = agentArgs({ ...codex, session: "t1" }).args;
    expect(resumed.slice(0, 2)).toEqual(["exec", "resume"]);
    expect(resumed).not.toContain("-C");
    expect(resumed.slice(-2)).toEqual(["t1", "-"]);
  });

  it("gives opencode the prompt as its last argument", () => {
    const { args, stdin } = agentArgs({ ...base, cli: "opencode", model: "opencode-go/x", effort: "" });
    expect(args.at(-1)).toBe("hi");
    expect(args).not.toContain("--variant");
    expect(stdin).toBe("");
  });
});

describe("what each CLI answers", () => {
  it("reads claude's session, tools and final reply", () => {
    const { events, outcome } = read("claude", [
      { type: "system", subtype: "init", session_id: "s1" },
      { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "ls" } }] } },
      { type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: "/w/a" } }] } },
      { type: "rate_limit_event", rate_limit_info: { status: "allowed", overageStatus: "rejected" } },
      { type: "result", subtype: "success", is_error: false, result: "Done. The rate limit is documented.", session_id: "s1" },
    ]);
    expect(outcome).toEqual({ reply: "Done. The rate limit is documented.", session: "s1" });
    expect(events).toEqual([{ kind: "command", text: "ls" }, { kind: "file", path: "/w/a" }]);
  });

  it("sees claude's limit with its reset time", () => {
    const { outcome } = read(
      "claude",
      [
        { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1796712600 } },
        { type: "result", subtype: "success", is_error: true, api_error_status: 429, result: "You've hit your limit" },
      ],
      1,
    );
    expect(outcome.limit).toEqual({ resetsAt: 1796712600 });
    expect(outcome.reply).toBeUndefined();
  });

  it("reads codex, and its usage limit", () => {
    const ok = read("codex", [
      { type: "thread.started", thread_id: "t1" },
      { type: "item.completed", item: { type: "agent_message", text: "First" } },
      { type: "item.started", item: { type: "command_execution", command: "pnpm test" } },
      { type: "item.completed", item: { type: "file_change", changes: [{ path: "/w/a" }] } },
      { type: "item.completed", item: { type: "agent_message", text: "Last" } },
      { type: "turn.completed" },
    ]);
    expect(ok.outcome).toEqual({ reply: "Last", session: "t1" });
    expect(ok.events).toContainEqual({ kind: "file", path: "/w/a" });
    const limited = read("codex", [{ type: "turn.failed", error: { message: "You've hit your usage limit." } }], 1);
    expect(limited.outcome.limit).toEqual({});
  });

  it("reads opencode's last step as the reply", () => {
    const { outcome, events } = read("opencode", [
      { type: "step_start", sessionID: "o1", part: {} },
      { type: "text", sessionID: "o1", part: { text: "Let me look." } },
      { type: "tool_use", sessionID: "o1", part: { tool: "bash", state: { input: { command: "ls" } } } },
      { type: "step_finish", sessionID: "o1", part: { reason: "tool-calls" } },
      { type: "step_start", sessionID: "o1", part: {} },
      { type: "text", sessionID: "o1", part: { text: "All good." } },
      { type: "step_finish", sessionID: "o1", part: { reason: "stop" } },
    ]);
    expect(outcome).toEqual({ reply: "All good.", session: "o1" });
    expect(events).toContainEqual({ kind: "command", text: "ls" });
  });

  it("gives no reply when a run is cut off", () => {
    const cut = read("opencode", [{ type: "step_finish", sessionID: "o1", part: { reason: "tool-calls" } }], 1);
    expect(cut.outcome.reply).toBeUndefined();
    expect(cut.outcome.error).toBeTruthy();
  });
});

describe("running a CLI", () => {
  /** A fake CLI made of a shell script. */
  function script(body: string): string {
    const file = join(temp(), "cli");
    put(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
    return file;
  }

  it("sends the prompt on stdin and reads the answer", async () => {
    const binary = script(`read -r line; printf '{"type":"result","subtype":"success","result":"%s","session_id":"s"}\\n' "$line"`);
    const run = runAgent(binary, process.env as Record<string, string>, { ...base, cwd: temp() }, () => {});
    expect(await run.done).toEqual({ reply: "hi", session: "s" });
  });

  it("stops the whole process group", async () => {
    const run = runAgent(script("sleep 30 & wait"), process.env as Record<string, string>, { ...base, cwd: temp() }, () => {});
    await run.stop();
    expect(await run.done).toEqual({ stopped: true });
  });

  it("reports a program that cannot start", async () => {
    const run = runAgent("/nowhere/cli", {}, { ...base, cwd: temp() }, () => {});
    expect((await run.done).error).toBeTruthy();
  });
});
