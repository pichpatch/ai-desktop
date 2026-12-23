// The helpers a role can hand work to: a template for each built-in role, which you edit in
// Settings. A helper runs inside the role's own CLI, on its own model when that CLI has it.
import { validChoice } from "./roles";

export const SUB_AGENT_NAME = /^[a-z][a-z0-9-]{0,29}$/;
const MAX = 8;
const WHEN_MAX = 300;
const PROMPT_MAX = 4000;

const agent = (name: string, when: string, prompt: string): SubAgent => ({ name, when, prompt });
const BACK = "Report back what you did, how you checked it and what is left. You do not see the conversation: work from what you were handed.";

/** What a built-in role starts with, until you save your own list. */
const DEFAULTS: Record<string, SubAgent[]> = {
  dev: [
    agent("poc", "Try an idea quickly to learn whether it works, before building it properly.", `You build a throwaway proof of concept. Answer the one question asked with the least code, outside the product code where you can. Say whether it works and what a real version would need. ${BACK}`),
    agent("feature", "Implement a feature that stands alone, with its tests.", `You implement one self-contained feature. Follow the project's patterns, change only what the feature needs, and add tests that would fail without it. ${BACK}`),
    agent("logic", "Work through difficult logic: an algorithm, a state machine or a data rule.", `You work out one piece of difficult logic. Name the cases and edge cases first, then write the smallest correct code and a test for each case. ${BACK}`),
  ],
  design: [
    agent("wireframe", "Draft the layout and states of a screen or component.", `You draft wireframes. Name each component as existing, extended or new, and show its loading, empty, error and full states. ${BACK}`),
  ],
  qa: [
    agent("test-writer", "Write tests for a change from what it should do.", `You write tests from the requirements, not from the code. Cover the normal case, the edges and the failures. ${BACK}`),
  ],
  cybersecurity: [
    agent("code-scan", "Read a change or an area of code for security problems.", `You review code for security problems. Report each with its file and line, how it could be exploited and the fix. Do not change code. ${BACK}`),
  ],
};

/** The template of a role; your own roles start with none. */
export const defaultSubAgents = (role: string): SubAgent[] => DEFAULTS[role] ?? [];

/** A list as sent or saved, checked: each part becomes a program argument or a file. Test: test/team-sub-agents.test.ts */
export function subAgentList(values: unknown): { list: SubAgent[] } | { why: string } {
  if (!Array.isArray(values) || values.length > MAX) return { why: `A role has at most ${MAX} sub-agents.` };
  const list: SubAgent[] = [];
  for (const value of values as any[]) {
    const name = String(value?.name ?? "").trim();
    const when = String(value?.when ?? "").replace(/\s+/g, " ").trim();
    const prompt = String(value?.prompt ?? "").trim();
    if (!SUB_AGENT_NAME.test(name)) return { why: "A sub-agent's name has small letters, digits and dashes, and starts with a letter." };
    if (list.some((a) => a.name === name)) return { why: `There are two sub-agents named ${name}.` };
    if (!when || !prompt) return { why: `Say when to use ${name} and what it does.` };
    if (when.length > WHEN_MAX || prompt.length > PROMPT_MAX) return { why: `${name}: "when" has at most ${WHEN_MAX} characters and the instructions ${PROMPT_MAX.toLocaleString("en-US")}.` };
    const chosen = value.model ? validChoice({ cli: value.model.cli, model: value.model.model, effort: "" }) : undefined;
    if (value.model && !chosen) return { why: `${name}: choose its model again.` };
    list.push({ name, when, prompt, ...(chosen ? { model: { cli: chosen.cli, model: chosen.model } } : {}) });
  }
  return { list };
}

/** What a role is told about its helpers, or "". agy cannot be given them. */
export function subAgentSection(list: SubAgent[], cli: string | undefined): string {
  if (!list.length || cli === "agy") return "";
  return [
    "## Sub-agents",
    "",
    "Hand a piece of work to one of these when it fits. Each starts without your conversation, so give it what it needs.",
    "",
    ...list.map((a) => `- \`${a.name}\`: ${a.when}`),
  ].join("\n");
}

/** A Codex agent's own config file: TOML basic strings are written as JSON ones. Test: test/team-sub-agents.test.ts */
export function codexAgentFile(agent: SubAgent): string {
  const toml = (text: string) => JSON.stringify(text).replace(/\x7f/g, "\\u007f");
  const model = agent.model?.cli === "codex" ? `model = ${toml(agent.model.model)}\n` : "";
  return `developer_instructions = ${toml(agent.prompt)}\n${model}`;
}
