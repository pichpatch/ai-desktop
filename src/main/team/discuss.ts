import { lookup as dnsLookup } from "node:dns/promises";
// What a discussion command reads from you: which models take part, and whether a pentest
// target is on this machine (Issue #2, SEC-3). Pure functions, except loopbackOnly, which looks a name up.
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

/** The letter of a choice, from `a`. Test: test/team-discuss.test.ts */
export const letter = (index: number): string => String.fromCharCode(97 + index);

/**
 * Your reply naming participants by letter, each with an optional role: "a c" or "a:dev, c:qa".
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

/** The lead role's lines `a: qa`, for the participants of a brainstorm about an Issue. Test: test/team-discuss.test.ts */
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
export function targetOf(input: string): { target: string; local: boolean; host: string; named: boolean } | undefined {
  const target = input.trim();
  // One word of URL characters: no spaces, and no "@" or "\" that could hide the real host.
  if (!/^[A-Za-z0-9._~:/?#[\]%&=+-]{1,500}$/.test(target)) return undefined;
  const bare = target === "::1" ? "[::1]" : target;
  const web = /^https?:\/\//i.test(bare);
  // Any other "://" could put the host that is really meant before the one that is read.
  if (!web && bare.includes("://")) return undefined;
  const url = web ? bare : `http://${bare}`;
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return undefined;
  }
  if (!host) return undefined;
  // Classified as typed: a spelling that the parser turns into another host is not local.
  const written = url.slice(url.indexOf("://") + 3).split(/[/?#]/)[0].replace(/:\d{0,5}$/, "").toLowerCase();
  const fixed = ["127.0.0.1", "[::1]"].includes(host);
  // localhost, *.localhost and *.test are only names: a hosts file can point them anywhere, so they are
  // on this machine only when they resolve here (loopbackOnly).
  const named = host === "localhost" || /^([a-z0-9-]+\.)+(localhost|test)$/.test(host);
  return { target, local: (fixed || named) && written === host, host, named };
}

type Lookup = (host: string) => Promise<{ address: string }[]>;
const systemLookup: Lookup = (host) => dnsLookup(host, { all: true, verbatim: true });

/**
 * Whether every address a name resolves to is this machine's loopback, so a hosts-file or DNS entry
 * for shop.test that points elsewhere is not treated as local. Fails closed: no answer in 3 s, an error or no address is false.
 * Test: test/team-discuss.test.ts
 */
export async function loopbackOnly(host: string, lookup: Lookup = systemLookup): Promise<boolean> {
  const loopback = (address: string) => /^127\./.test(address) || address === "::1";
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("timeout")), 3000)));
  try {
    const found = await Promise.race([lookup(host), late]);
    return found.length > 0 && found.every((a) => loopback(a.address));
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
