// What a role is sent. A new session gets the role file, then the role's own context files, then
// the conversation; a resumed one only what is new. After a model change it also gets the record of the unfinished work.
import { contextSection } from "./context";

export interface Progress {
  request: string;
  from: string;
  model: string;
  status: "running" | "done" | "stopped" | "interrupted" | "failed";
  files: string[];
  commands: string[];
  lastMessage: string;
  response: string;
}

export interface PromptInput {
  role: string;
  project: { name: string; brief: string; directory: string };
  sessionDir: string;
  /** Only for a new session. */
  roleFile?: string;
  /** The conversation to include: all of it, or what is new. */
  chat: ChatEntry[];
  from: string;
  request: string;
  handoff?: { record: Progress | undefined; git: string };
  /** The role's last task, for a new session that is not taking over unfinished work. */
  record?: Progress;
  /** The run the owner stopped to send this message. */
  interrupted?: Progress;
}

const CHAT_MAX = 60_000;

/** For an AI that cannot be given the team tools: how it uses them in its reply. */
export const TEAM_LINES = [
  "## The team tools on this AI",
  "You have no team_react, team_ask, team_done or team_outcome tool here. To use one, write it as the very last lines of your reply, outside any code block, one line each:",
  'Team: {"tool":"team_react","emoji":"eyes"}',
  'Team: {"tool":"team_ask","to":"qa","question":"..."}',
  'Team: {"tool":"team_done","topic":1}',
  'Team: {"tool":"team_outcome","topic":1,"status":"decided","decision":"...","reason":"..."}',
  'team_ask may add "refs" (a list of file#section). team_outcome\'s status is decided, rejected or needs-user, and it may add "changes", "follow_up", "assumptions" and "overturns" (topic numbers). Each line is one JSON object. Write one only when you mean it.',
].join("\n");

/** Sent with each of your messages, so a resumed session has it too. */
const ANSWERING = [
  "## How to answer the owner",
  "These rules win over the length of your report format. Endings the app reads stay as they are.",
  "- Keep the reply to about 10 lines: the result first, then only what the owner must know. Put details in your documents and name the file.",
  "- Ask at most one question in a reply, the most important one; the others wait for its answer.",
  "- If another role's question to the owner is still unanswered in the conversation, do not ask yours yet: say in one line that you have one waiting.",
  "- Give a question's choices as A and B (and C), the recommended one first, each saying what will happen.",
].join("\n");

/** The newest messages that fit, oldest first, without the app's notices. Test: test/team-engine.test.ts */
function conversation(chat: ChatEntry[], file: string): string {
  const lines = chat.filter((e) => e.kind === "message").map((e) => `[${e.by ? `${e.from}, ${e.by}` : e.from}] ${e.text}`);
  let size = 0;
  let first = lines.length;
  while (first > 0 && size + lines[first - 1].length <= CHAT_MAX) size += lines[--first].length;
  const left = first > 0 ? [`(${first} older messages left out; they are in ${file})`] : [];
  return [...left, ...lines.slice(first)].join("\n\n");
}

/** Test: test/team-engine.test.ts */
function handoffText({ record, git }: { record: Progress | undefined; git: string }): string {
  const list = (items: string[] | undefined) => (items?.length ? items.map((i) => `- ${i}`).join("\n") : "- none recorded");
  return [
    "## Unfinished work to continue",
    "Another run was working on this task and stopped before finishing. Check what is already done before you change anything.",
    `Files it changed:\n${list(record?.files)}`,
    `Commands it ran:\n${list(record?.commands)}`,
    record?.lastMessage ? `Its last message:\n${record.lastMessage}` : "",
    git,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** What the role was doing when the owner cut in. Test: test/team-engine.test.ts */
function interruptedText(record: Progress): string {
  const list = (items: string[]) => (items.length ? items.map((i) => `- ${i}`).join("\n") : "- none recorded");
  return [
    "## You were interrupted",
    "The owner stopped your earlier task to send the message below. Do not continue the earlier task unless asked. Its changes are still in place.",
    `The earlier task: ${record.request}`,
    `Files it changed:\n${list(record.files)}`,
    `Commands it ran:\n${list(record.commands)}`,
  ].join("\n\n");
}

/** The text of one role call. Test: test/team-engine.test.ts */
export function buildPrompt(input: PromptInput): string {
  const fresh = input.roleFile !== undefined;
  const talk = conversation(input.chat, `${input.sessionDir}/conversation.yaml`);
  const parts = [`You are \`${input.role}\` in the AI Desktop team.`];
  if (fresh) {
    parts.push(
      input.roleFile!,
      contextSection(input.project.directory, input.role),
      `## Project\n${input.project.name}, in ${input.project.directory}\n${input.project.brief}`.trim(),
      `The team's files for this session are in ${input.sessionDir}.`,
    );
  }
  if (talk) parts.push(`## ${fresh ? "Conversation so far" : "New since your last turn"}\n\n${talk}`);
  if (fresh && input.record?.response) {
    parts.push(`## Your own record\n\nYour last task: ${input.record.request}\n\nYour answer: ${input.record.response}`);
  }
  if (input.handoff) parts.push(handoffText(input.handoff));
  if (input.interrupted) parts.push(interruptedText(input.interrupted));
  const names: Record<string, string> = { you: "the owner", command: "a command the owner started", app: "the app" };
  const from = names[input.from] ?? input.from;
  if (input.from === "you") parts.push(ANSWERING);
  parts.push(`## Your task now, from ${from}\n\n${input.request}`);
  return parts.join("\n\n");
}
