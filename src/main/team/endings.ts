// The lines the app reads at the end of a reply (Issue #2): verdict, parts, owner, Issue, PR,
// and the yes or no of pm's judgement questions.

export const PARTS = ["User requirement", "Business Requirement", "Design", "Technical", "Security", "QA Preparation"] as const;
export type Part = (typeof PARTS)[number];

/** Who fixes a concern about each part, in the order fixers run. */
export const PART_OWNER: Record<Part, string> = {
  "User requirement": "pm",
  "Business Requirement": "po",
  Design: "design-lead",
  Technical: "tech-lead",
  Security: "cybersecurity",
  "QA Preparation": "qa-lead",
};

/** The reply's lines outside code blocks, so quoted examples count for nothing. Test: test/team-parse.test.ts */
function plain(reply: string): string[] {
  let code = false;
  return reply.split("\n").filter((line) => {
    if (/^\s*(```|~~~)/.test(line)) {
      code = !code;
      return false;
    }
    return !code;
  });
}

/** The value of the last `Key:` line, if any. Test: test/team-parse.test.ts */
function last(reply: string, key: string): string | undefined {
  const found = plain(reply).findLast((line) => line.startsWith(`${key}:`));
  return found?.slice(key.length + 1).trim();
}

/** `Verdict: accept` or `Verdict: concerns`; undefined when there is none or it says something else. Test: test/team-parse.test.ts */
export function verdictOf(reply: string): "accept" | "concerns" | undefined {
  const value = last(reply, "Verdict")?.toLowerCase().replace(/[.\s]+$/, "");
  const status = value ?? plain(reply).map(line => line.trim().toLowerCase()).filter(Boolean).at(-1);
  if (["accept", "ready", "no blocking finding", "no security impact", "approved", "passed", "full test passed"].includes(status ?? "")) return "accept";
  if (["concerns", "not ready", "failed", "full test failed", "blocking finding"].includes(status ?? "")) return "concerns";
  return undefined;
}

/** The parts the concerns are about, in fixing order. Test: test/team-parse.test.ts */
export function partsOf(reply: string): Part[] {
  const named = plain(reply)
    .filter((line) => line.startsWith("Part:"))
    .map((line) => line.slice(5).trim().toLowerCase());
  return PARTS.filter((part) => named.some((n) => n.startsWith(part.toLowerCase())));
}

/** Why the owner is needed, if the reply says so. Test: test/team-parse.test.ts */
export function needsOwner(reply: string): string | undefined {
  if (plain(reply).filter(line => line.trim()).at(-1)?.trim().toLowerCase() === "blocked") return reply;
  return last(reply, "Needs owner") || (/^(?:Result:\s*(?:waiting for user|blocked|partly done)|Verdict:\s*(?:blocked|disagree))\b/im.test(reply) ? reply : undefined);
}

/** Whether a placeholder line such as `Pending: po` is left, not the word in a sentence. Test: test/team-parse.test.ts */
export function isPending(text: string): boolean {
  return /^[\s>*_-]*Pending(?:[ \t]*:|[ \t.*_]*$)/im.test(text);
}

/** Whether a PR body records a passed QA run; "not passed" does not count. Test: test/team-parse.test.ts */
export function qaRecorded(body: string): boolean {
  return /^(?:passed|[ \t>*#-]*QA(?: result| status)?[ \t*]*[:—-]?[ \t*]*(?:✅[ \t]*passed|passed|✅))[ \t.*]*$/im.test(body);
}

/** The number on an `Issue: #N` or `PR: #N` line. Test: test/team-parse.test.ts */
export function numberOf(reply: string, key: "Issue" | "PR"): number | undefined {
  const found = /^#(\d{1,7})\b/.exec(last(reply, key) ?? "");
  return found ? Number(found[1]) : undefined;
}

/** The yes or no on the reply's last line; an unreadable answer counts as yes. Test: test/team-parse.test.ts */
export function yesOrNo(reply: string): boolean {
  const end = reply.trim().split("\n").at(-1) ?? "";
  return !/^\W*no\b/i.test(end);
}
