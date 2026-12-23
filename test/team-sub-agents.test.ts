// The helpers a role can hand work to, and how each CLI is given them.
import { describe, expect, it } from "vitest";
import { commandFor, type RunSpec } from "../src/main/team/adapters";
import { codexAgentFile, defaultSubAgents, subAgentList, subAgentSection } from "../src/main/team/sub-agents";

const poc: SubAgent = { name: "poc", when: "Try an idea", prompt: 'Say "hi"\nthen stop', model: { cli: "claude", model: "claude-haiku-5-5" } };
const spec = (cli: "claude" | "codex" | "opencode" | "agy", agents: RunSpec["agents"], more: Partial<RunSpec> = {}): RunSpec => ({
  role: "dev", choice: { cli, model: "m", effort: "" }, prompt: "go", cwd: "/p", extraDirs: [], agents, ...more,
});
const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

describe("sub-agents", () => {
  it("checks a list, and starts a built-in role with a template", () => {
    expect(defaultSubAgents("dev").map((a) => a.name)).toEqual(["poc", "feature", "logic"]);
    expect(defaultSubAgents("analyst")).toEqual([]);
    for (const role of ["dev", "design", "qa", "cybersecurity"]) expect(subAgentList(defaultSubAgents(role))).toHaveProperty("list");
    expect(subAgentList([poc])).toEqual({ list: [poc] });
    for (const bad of [{ ...poc, name: "../x" }, { ...poc, when: "" }, { ...poc, model: { cli: "claude", model: "-x" } }]) {
      expect(subAgentList([bad])).toHaveProperty("why");
    }
    expect(subAgentList([poc, poc])).toHaveProperty("why");
    expect(subAgentSection([poc], "claude")).toContain("`poc`: Try an idea");
    expect(subAgentSection([poc], "agy")).toBe("");
  });

  it("gives each CLI the helper, with its model only where that CLI has it", () => {
    const claude = commandFor(spec("claude", [poc])).args;
    expect(JSON.parse(after(claude, "--agents"))).toEqual({ poc: { description: "Try an idea", prompt: poc.prompt, model: "claude-haiku-5-5" } });
    expect(commandFor(spec("claude", [poc], { readOnly: true })).args).not.toContain("--agents");

    const codex = commandFor(spec("codex", [{ ...poc, file: "/a/poc.toml" }])).args;
    expect(codex).toContain('agents.poc.description="Try an idea"');
    expect(codex).toContain('agents.poc.config_file="/a/poc.toml"');
    expect(codexAgentFile(poc)).toBe('developer_instructions = "Say \\"hi\\"\\nthen stop"\n');
    expect(codexAgentFile({ ...poc, model: { cli: "codex", model: "gpt-6-luna" } })).toContain('model = "gpt-6-luna"');

    const opencode = commandFor(spec("opencode", [poc]));
    expect(JSON.parse(opencode.env!.OPENCODE_CONFIG_CONTENT)).toEqual({ agent: { poc: { mode: "subagent", description: "Try an idea", prompt: poc.prompt } } });
    expect(commandFor(spec("opencode", [])).env).toBeUndefined();
  });
});
