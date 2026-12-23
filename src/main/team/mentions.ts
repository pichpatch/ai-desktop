// Who a message is for. Yours: the `@role` words at its start. An agent's: the `@role: request`
// paragraphs at the very end of its final reply, so quoted text runs nothing.
import { isRole, LEAD } from "./roles";

/** The roles named at the start of your message. Test: test/team-parse.test.ts */
export function ownerTargets(text: string): { roles: string[]; unknown: string[] } {
  const lead = /^\s*((?:@[a-z-]+[,:\s]+|@[a-z-]+$)+)/.exec(text)?.[1] ?? "";
  const names = [...new Set([...lead.matchAll(/@([a-z-]+)/g)].map((m) => m[1]))];
  return { roles: names.filter(isRole), unknown: names.filter((n) => !isRole(n)) };
}

/**
 * The roles a chat entry is for, besides its writer. A chat saved before entries said so: your
 * message is for the roles it names, or the lead role. Test: test/team-parse.test.ts
 */
export function audience(entry: ChatEntry): string[] {
  if (entry.to) return entry.to;
  if (entry.from !== "you") return [];
  const { roles } = ownerTargets(entry.text);
  return roles.length ? roles : [LEAD];
}

/**
 * Whether a role reads an entry: everything in a feature's or the project's chat, and of the
 * private chats only its own.
 */
export const visibleTo = (entry: ChatEntry, role: string): boolean =>
  !entry.dm || entry.dm === role || entry.from === role || audience(entry).includes(role);

const REQUEST = /^@([a-z-]+):\s*(.*)$/;
// The other lines the app reads at the end of a reply; they may follow the requests.
const ENDING = /^(Verdict|Part|Needs owner|Issue|PR):/;

/** The requests an agent ends its reply with. Test: test/team-parse.test.ts */
export function agentRequests(reply: string): { role: string; request: string }[] {
  const paragraphs = reply
    .trim()
    .split(/\n\s*\n/)
    .map((p) => p.split("\n").filter((line) => !ENDING.test(line)).join("\n").trim())
    .filter(Boolean);
  const tail: string[] = [];
  while (paragraphs.length) {
    const lines = paragraphs.pop()!.split("\n");
    const first = lines.findIndex((line) => REQUEST.test(line));
    const before = [...paragraphs, ...lines.slice(0, first)].join("\n");
    // An odd number of fences before it means the line is inside a code block.
    if (first < 0 || (before.match(/^```/gm)?.length ?? 0) % 2) break;
    tail.unshift(lines.slice(first).join("\n"));
    // Prose above it: the requests start here.
    if (first > 0) break;
  }
  const requests: { role: string; request: string }[] = [];
  for (const line of tail.join("\n").split("\n")) {
    const found = REQUEST.exec(line);
    if (found) requests.push({ role: found[1], request: found[2] });
    else if (requests.length) requests.at(-1)!.request += `\n${line}`;
  }
  return requests.map((r) => ({ role: r.role, request: r.request.trim() })).filter((r) => r.request);
}

const TEAM = /^Team:\s*(\{.*\})\s*$/;

/**
 * The `Team:` lines a reply ends with, which is how an AI without the team tools uses them, and the
 * reply without them. Read like `@` lines: only at the very end, never inside a code block.
 * Test: test/team-agy.test.ts
 */
export function teamLines(reply: string): { calls: { tool: string; args: unknown }[]; text: string } {
  const lines = reply.trimEnd().split("\n");
  const keep = [...lines];
  const calls: { tool: string; args: unknown }[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trimEnd();
    if (!line || ENDING.test(line)) continue;
    const found = TEAM.exec(line);
    // An odd number of fences before it means the line is inside a code block.
    if (!found || lines.slice(0, i).filter((l) => /^\s*(```|~~~)/.test(l)).length % 2) break;
    let args: any;
    try {
      args = JSON.parse(found[1]);
    } catch {
      // An unreadable line is still a request: it is refused, not shown as if it had run.
    }
    calls.unshift({ tool: typeof args?.tool === "string" ? args.tool : "", args });
    keep.splice(i, 1);
  }
  return { calls, text: keep.join("\n").trim() };
}
