// What a discussion command reads from you: which models take part, and whether a pentest
// target is on this machine (Issue #2, SEC-3). Pure functions; nothing is looked up.
import { choiceKey, isRole } from "./roles";

export interface Participant {
  /** A model chosen for a brainstorm may have no role. */
  role?: string;
  choice: ModelChoice;
}

/** Every registered model once, whatever its effort, in the order first seen. Test: test/team-discuss.test.ts */
export function distinctModels(lists: ModelChoice[][]): ModelChoice[] {
  const found = new Map<string, ModelChoice>();
  for (const choice of lists.flat()) if (!found.has(choiceKey(choice))) found.set(choiceKey(choice), choice);
  return [...found.values()].slice(0, 26);
}

export const letter = (index: number): string => String.fromCharCode(97 + index);

/**
 * Your reply naming participants by letter, each with an optional role: "a c" or "a:po, c:tech-lead".
 * Returns what is wrong as text. Test: test/team-discuss.test.ts
 */
export function chosenModels(reply: string, models: ModelChoice[]): Participant[] | string {
  const words = reply.trim().toLowerCase().split(/[\s,]+/).filter(Boolean);
  const chosen = new Map<number, Participant>();
  for (const word of words) {
    const [name, role, ...rest] = word.split(":");
    const index = name.length === 1 ? name.charCodeAt(0) - 97 : -1;
    if (!models[index] || rest.length) return `"${word}" is not one of the letters.`;
    if (role !== undefined && !isRole(role)) return `There is no role named ${role}.`;
    chosen.set(index, { choice: models[index], role });
  }
  return chosen.size < 2 ? "Choose at least 2 different models." : [...chosen.values()];
}

/** pm's lines `a: po`, for the participants of a brainstorm about an Issue. Test: test/team-discuss.test.ts */
export function assignedRoles(reply: string, participants: Participant[]): Participant[] {
  const roles = new Map<number, string>();
  for (const match of reply.matchAll(/^\W*([a-z])\s*[:)]\s*`?([a-z-]+)`?/gim)) {
    const role = match[2].toLowerCase();
    if (isRole(role)) roles.set(match[1].toLowerCase().charCodeAt(0) - 97, role);
  }
  return participants.map((p, i) => ({ ...p, role: p.role ?? roles.get(i) }));
}

/**
 * A pentest target as typed: one host or URL. `local` only for this machine's own names, so any
 * other, private network addresses included, needs your yes. Test: test/team-discuss.test.ts
 */
export function targetOf(input: string): { target: string; local: boolean } | undefined {
  const target = input.trim();
  // One word of URL characters: no spaces, and no "@" or "\" that could hide the real host.
  if (!/^[A-Za-z0-9._~:/?#[\]%&=+-]{1,500}$/.test(target)) return undefined;
  const bare = target === "::1" ? "[::1]" : target;
  const url = bare.includes("://") ? bare : `http://${bare}`;
  const written = url.slice(url.indexOf("://") + 3).split(/[/?#]/)[0];
  const host = written.replace(/:\d{0,5}$/, "").toLowerCase();
  try {
    new URL(url);
  } catch {
    return undefined;
  }
  if (!host) return undefined;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(host) || /^([a-z0-9-]+\.)+(localhost|test)$/.test(host);
  return { target, local };
}
