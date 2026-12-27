// agy as a role runner (Issue #8): its arguments, its stream and the `Team:` lines it writes. The
// lines are as agy 1.5.27 printed them in tiny runs, with shorter paths and ids. No agy is run.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { standIn as program } from "./stand-in";
import { commandFor, isPayAsYouGo, parseAgyModels, readEvent, type RunSpec } from "../src/main/team/adapters";
import { teamLines } from "../src/main/team/mentions";
import { runCli } from "../src/main/team/runner";

const root = mkdtempSync(join(tmpdir(), "ai-desktop-agy-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const spec = (more: Partial<RunSpec> = {}): RunSpec => ({
  role: "dev",
  choice: { cli: "agy", model: "gemini-4-hydrogen-low", effort: "" },
  prompt: "You are `dev`.",
  cwd: root,
  extraDirs: ["/session", "/skills"],
  ...more,
});

const usage = (input: number, output: number, cache: number) => ({ input_tokens: input, output_tokens: output, thinking_tokens: 0, cache_read_tokens: cache, total_tokens: input + output });
const step = (value: object) => ({ event: "step_update", step_update: { conversation_id: "c-1", ...value } });
const result = (value: object) => ({ event: "result", result: { conversation_id: "c-1", usage: usage(26735, 251, 17931), ...value } });
const RECORDED = [
  { event: "init", conversation_id: "c-1", init: { model: "gemini-4-hydrogen-low", permission_mode: "request-review" } },
  step({ step_index: 0, state: "DONE", step_type: "user_input" }),
  step({ step_index: 4, state: "DONE", step_type: "agent_response", usage: usage(10906, 194, 0) }),
  step({ step_index: 5, state: "ACTIVE", step_type: "tool", tool_name: "write_file", tool_info: { name: "write_file", parameters: { Path: "/p/word.txt" } } }),
  step({ step_index: 5, state: "DONE", step_type: "tool", tool_name: "write_file", tool_info: { name: "write_file", parameters: { Path: "/p/word.txt" } } }),
  step({ step_index: 7, state: "ACTIVE", step_type: "tool", tool_name: "run_command", tool_info: { name: "run_command", parameters: { CommandLine: "ls ." } } }),
  step({ step_index: 7, state: "DONE", step_type: "tool", tool_name: "run_command", tool_info: { name: "run_command", parameters: { CommandLine: "ls ." }, output: "word.txt" } }),
  step({ step_index: 8, state: "ACTIVE", step_type: "agent_response", text_delta: "do" }),
  step({ step_index: 8, state: "DONE", step_type: "agent_response", text_delta: "ne\n", usage: usage(2151, 9, 9074) }),
  result({ status: "SUCCESS", response: "done\n", num_turns: 2 }),
];

/** A stand-in agy that prints these lines. */
function standIn(name: string, events: object[]): string {
  return program(root, name, `cat <<'END'\n${events.map((e) => JSON.stringify(e)).join("\n")}\nEND`);
}

describe("agy arguments (AC-01, SEC-2.6)", () => {
  it("runs a role with all permissions, and resumes its conversation", () => {
    expect(commandFor(spec()).args).toEqual([
      "-p", "You are `dev`.", "--output-format", "stream-json", "--model", "gemini-4-hydrogen-low", "--disable-slash-commands",
      "--add-dir", "/session", "--add-dir", "/skills", "--dangerously-skip-permissions",
    ]);
    const resumed = commandFor(spec({ sessionId: "c-1", choice: { cli: "agy", model: "m", effort: "high" } })).args;
    expect(resumed.join(" ")).toContain("--effort high --dangerously-skip-permissions --conversation c-1");
  });

  it.runIf(process.platform === "win32")("sends a prompt too long for a Windows command line as input", () => {
    const prompt = `You are "dev".\n${"x".repeat(40_000)}`;
    const { args, stdin } = commandFor(spec({ prompt }));
    expect(args.join(" ").length).toBeLessThan(1000);
    expect(args.slice(0, 2)).toEqual(["--input-format", "stream-json"]);
    expect(args).not.toContain("-p");
    expect(stdin.trimEnd()).not.toContain("\n");
    expect(JSON.parse(stdin)).toEqual({ event: "user", message: { role: "user", content: prompt } });
  });

  it("runs a consultant with no auto-approval, and refuses it writing and running for that run", () => {
    const args = commandFor(spec({ readOnly: true })).args;
    expect(args).toContain("--sandbox");
    const settings = JSON.parse(args[args.indexOf("--settings") + 1]);
    expect(settings.permissions.deny).toEqual(["write_file(*)", "command(*)", "unsandboxed(*)", "mcp(*)", "execute_url(*)"]);
    expect(commandFor(spec()).args).not.toContain("--settings");
    expect(args).not.toContain("--dangerously-skip-permissions");
    expect(args).not.toContain("--mode");
  });
});

describe("agy stream (AC-01)", () => {
  it("gives the reply, the conversation, the files, commands and context size", async () => {
    const seen: any[] = [];
    const run = await runCli(standIn("ok", RECORDED), spec(), { PATH: "/usr/bin:/bin" }, (u) => seen.push(u)).result;
    expect(run).toEqual({ reply: "done", sessionId: "c-1", context: 11225 });
    expect(seen.filter((u) => u.file)).toEqual([{ file: "/p/word.txt" }]);
    expect(seen.filter((u) => u.command)).toEqual([{ command: "ls ." }]);
    // The pieces of the reply arrive as the whole so far.
    expect(seen.filter((u) => u.text).map((u) => u.text)).toEqual(["do", "done\n"]);
    expect(seen).toContainEqual({ tokens: 44917, read: 44666, write: 251, total: true });
  });

  it("is a failure on an error result, a limit when it says so, and names a refused tool", () => {
    expect(readEvent("agy", result({ status: "ERROR", error: "boom" })).at(-1)).toEqual({ failed: "boom" });
    expect(readEvent("agy", result({ status: "ERROR", error: { message: "Quota exceeded" } })).at(-1)).toEqual({ limit: {} });
    const denied = readEvent("agy", result({ status: "SUCCESS", response: "", denied_actions: [{ action: "write_file", display_name: "Edit" }] }));
    expect(denied).toContainEqual({ failed: "agy was not allowed to: Edit" });
    // agy 1.6.4 changes a file that exists with another tool.
    expect(readEvent("agy", step({ state: "ACTIVE", step_type: "tool", tool_name: "edit_file", tool_info: { parameters: { Path: "/x" } } }))).toContainEqual({ file: "/x" });
    // A tool that fails is not recorded as done twice, and its error text runs nothing.
    expect(readEvent("agy", step({ state: "ERROR", step_type: "tool", tool_name: "write_file", tool_info: { parameters: { Path: "/x" } } }))).toEqual([]);
  });

  it("AC-09 reads the ids of `agy models`", () => {
    const output = "Fetching available models...\ngemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\ngemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\n";
    expect(parseAgyModels(output)).toEqual(["gemini-4-hydrogen-high", "gemini-4-hydrogen-low"]);
    expect(parseAgyModels("Error: not signed in\n")).toEqual([]);
  });

  it("is paid per use only on an account", () => {
    const choice = spec().choice;
    expect(isPayAsYouGo(choice, undefined)).toBe(false);
    expect(isPayAsYouGo({ ...choice, account: "acc-0123abcd" }, undefined)).toBe(true);
  });
});

describe("a key an AI repeats (SEC-2.2)", () => {
  const KEY = "sk-test-0123456789abcdef";
  const delta = (text: string) => step({ step_type: "agent_response", text_delta: text });

  it("is hidden in progress text split over two pieces, in commands and in the error", async () => {
    const events = [
      delta(`key ${KEY.slice(0, 10)}`),
      delta(`${KEY.slice(10)} end`),
      step({ state: "ACTIVE", step_type: "tool", tool_name: "run_command", tool_info: { parameters: { CommandLine: `echo ${KEY}` } } }),
      result({ status: "ERROR", error: `${"x".repeat(490)} ${KEY}` }),
    ];
    const seen: unknown[] = [];
    const run = await runCli(standIn("echo", events), spec(), { PATH: "/usr/bin:/bin" }, (u) => seen.push(u), KEY).result;
    const everything = JSON.stringify([run, seen]);
    // Not even its first half.
    expect(everything).not.toContain(KEY.slice(0, 10));
    expect(everything).toContain("key [key] end");
    expect(everything).toContain("echo [key]");
    expect(run.error).toBeDefined();
  });
});

describe("Team lines (AC-02)", () => {
  const done = 'Team: {"tool":"team_done","topic":1}';

  it("reads the lines at the end and takes them out of the reply", () => {
    const ask = 'Team: {"tool":"team_ask","to":"design","question":"which?"}';
    expect(teamLines(`Waiting.\n\n${ask}\n${done}\n`)).toEqual({
      calls: [
        { tool: "team_ask", args: { tool: "team_ask", to: "design", question: "which?" } },
        { tool: "team_done", args: { tool: "team_done", topic: 1 } },
      ],
      text: "Waiting.",
    });
    expect(teamLines(`ok\n${done}\nVerdict: accept`).text).toBe("ok\nVerdict: accept");
  });

  it("reads nothing quoted, indented or followed by other text", () => {
    for (const reply of [`\`\`\`\n${done}\n\`\`\``, `~~~\n${done}`, `    ${done}`, `${done}\nand that is how`, `Write \`${done}\``]) {
      expect(teamLines(reply).calls).toEqual([]);
    }
  });

  it("keeps an unreadable line as a request to be refused", () => {
    expect(teamLines("Team: {oops}").calls).toEqual([{ tool: "", args: undefined }]);
  });
});
