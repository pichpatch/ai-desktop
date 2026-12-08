// What a role is sent: everything from the files for a new session, only the news when resumed.
import { execFileSync } from "node:child_process";
import { stringify } from "yaml";
import type { Message } from "./store";

// Keeps a prompt small enough to pass to every CLI until chat compression exists (#7).
const CHAT_LIMIT = 60_000;
const DIFF_LIMIT = 20_000;

/** The chat as text, keeping the newest when it is long. App notes are left out. Test: test/prompt.test.ts */
export function chat(messages: Message[]): string {
  const lines = messages
    .filter((m) => m.from !== "app")
    .map((m) => `[${m.from}${m.to ? ` to ${m.to}` : ""}] ${m.text}`);
  const text = lines.join("\n\n");
  return text.length > CHAT_LIMIT ? `(older messages left out)\n\n${text.slice(-CHAT_LIMIT)}` : text;
}

/** A git command's output in a folder, or "" when it fails or the folder has no git. Test: test/prompt.test.ts */
export function git(directory: string, ...args: string[]): string {
  try {
    return execFileSync("git", ["-C", directory, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
      maxBuffer: 4 * 1024 * 1024,
    }).trim();
  } catch {
    return "";
  }
}

/** What a cut-off try left behind: its record and the folder's changes. Test: test/engine.test.ts */
export function handoff(directory: string, record: Record<string, unknown>): string {
  const status = git(directory, "status", "--short");
  const diff = git(directory, "diff", "HEAD");
  const parts = [
    "# Unfinished work to take over",
    "Another try at this request was cut off. Check what is already done, then finish it.",
    stringify(record, { lineWidth: 0 }).trim(),
  ];
  if (status) parts.push(`git status --short:\n${status}`);
  if (diff) parts.push(`git diff HEAD:\n${diff.length > DIFF_LIMIT ? `${diff.slice(0, DIFF_LIMIT)}\n(cut)` : diff}`);
  return parts.join("\n\n");
}

export interface Parts {
  role: string;
  /** Set only when a new session is started. */
  start?: { roleFile: string; name: string; directory: string; brief: string; files?: string; record?: string };
  history: string;
  handoff?: string;
  from: string;
  request: string;
}

/** Puts the prompt together; the unchanging parts come first, so a CLI can cache them. Test: test/prompt.test.ts */
export function buildPrompt({ role, start, history, handoff, from, request }: Parts): string {
  const parts: string[] = [];
  if (start) {
    parts.push(`You are \`${role}\` in AI Desktop. Your role file follows; it replaces any skill your host's instructions name.`);
    parts.push(start.roleFile.trim());
    parts.push(`# Project\n\nName: ${start.name}\nFolder: ${start.directory}\n${start.brief}`.trim());
    if (start.files) parts.push(`The app's files for this session are in ${start.files} (read them if you need more).`);
    if (history) parts.push(`# Conversation so far\n\n${history}`);
    if (start.record) parts.push(`# Your own record\n\n${start.record}`);
  } else if (history) {
    parts.push(`# New since your last turn\n\n${history}`);
  }
  if (handoff) parts.push(handoff);
  parts.push(`# Request from ${from}\n\n${request}`);
  return parts.join("\n\n");
}
