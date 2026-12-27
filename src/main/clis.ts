// The four CLIs: how to ask each one whether it is logged in, and how to sign in.
// Only the CLI's own status output is read, never its credential files.
import { usageWindow } from "./usage";

export interface Verdict {
  state: CliState;
  detail: string;
  usage?: CliUsage;
  /** OpenCode providers signed in with a subscription, as model prefixes. */
  subscriptions?: string[];
}

export interface Cli {
  id: CliId;
  name: string;
  statusArgs: string[];
  signInArgs: string[];
  site: string;
  parse(output: string, exitCode: number): Verdict;
}

const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
const UNKNOWN: Verdict = { state: "unknown", detail: "Could not read the status" };

/** The JSON object inside the output, or undefined. Test: test/main.test.ts */
function json(output: string): any {
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  if (start < 0 || end < start) return undefined;
  try {
    return JSON.parse(output.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

/** `claude auth status` to a verdict; keeps no personal field. Test: test/main.test.ts */
export function parseClaude(output: string): Verdict {
  const data = json(output);
  if (typeof data?.loggedIn !== "boolean") return UNKNOWN;
  if (!data.loggedIn) return { state: "logged-out", detail: "" };
  // Only these two fields: the rest can hold the account's email.
  const detail = [data.authMethod, data.subscriptionType].filter((v) => typeof v === "string").join(" · ");
  return { state: "logged-in", detail };
}

/** `codex login status` to a verdict. Test: test/main.test.ts */
export function parseCodex(output: string): Verdict {
  const text = output.replace(ANSI, "");
  if (/^\s*not logged in/im.test(text)) return { state: "logged-out", detail: "" };
  if (/^\s*logged in using chatgpt/im.test(text)) return { state: "logged-in", detail: "ChatGPT" };
  if (/^\s*logged in using an api key/im.test(text)) return { state: "logged-in", detail: "API key" };
  if (/^\s*logged in/im.test(text)) return { state: "logged-in", detail: "" };
  return UNKNOWN;
}

/** `opencode auth list` to a verdict, with provider names only. Test: test/main.test.ts */
export function parseOpencode(output: string, exitCode: number): Verdict {
  const text = output.replace(ANSI, "");
  const total = /(\d+)\s+credentials?/.exec(text);
  if (exitCode !== 0 || !total) return UNKNOWN;
  if (total[1] === "0") return { state: "logged-out", detail: "No providers" };
  const rows = [...text.matchAll(/^●\s+(.+?)\s+(api|oauth)\s*$/gm)];
  const subscriptions = rows.filter((m) => m[2] === "oauth").map((m) => m[1].toLowerCase().replace(/\s+/g, "-"));
  return { state: "logged-in", detail: rows.map((m) => m[1]).join(", ") || `${total[1]} providers`, subscriptions };
}

/** The arguments that make OpenCode 2 list its sign-ins; its own server, so none is left running. */
export const OPENCODE2_STATUS = ["auth", "list", "--standalone", "--format", "json"];

/** OpenCode 2's list of sign-ins to a verdict; account labels are not kept. Test: test/main.test.ts */
export function parseOpencode2(output: string, exitCode: number): Verdict {
  let list: any;
  try {
    list = JSON.parse(output.slice(output.indexOf("["), output.lastIndexOf("]") + 1));
  } catch {
    return UNKNOWN;
  }
  if (exitCode !== 0 || !Array.isArray(list)) return UNKNOWN;
  const connected = list.filter((p) => typeof p?.id === "string" && p.connections?.length);
  if (!connected.length) return { state: "logged-out", detail: "No providers" };
  const subscriptions = connected.filter((p) => p.connections.some((c: any) => c?.method === "oauth")).map((p) => p.id);
  return { state: "logged-in", detail: connected.map((p) => p.name ?? p.id).join(", "), subscriptions };
}

const FIVE_HOURS = /^(5|five)[ _-]?h(ours?|rs?)?$|^session$/i;

/** `agy usage --json` to a verdict; logged in only when it shows real usage. Test: test/main.test.ts */
export function parseAgy(output: string): Verdict {
  const data = json(output);
  // What a logged-out agy prints has not been seen, so anything else stays unknown.
  if (data?.status !== "SUCCESS") return UNKNOWN;
  const groups: any[] = data.command?.data?.groups ?? [];
  const windows = groups
    .flatMap((group) => group.buckets ?? [])
    .filter((bucket) => typeof bucket.remaining_fraction === "number" && typeof bucket.window === "string")
    // Only a weekly window has been seen; a 5 hour one is taken under any of its likely names.
    .map((bucket) => usageWindow(FIVE_HOURS.test(bucket.window) ? "5h" : bucket.window, bucket.remaining_fraction * 100, Date.parse(bucket.reset_time) / 1000));
  return windows.length ? { state: "logged-in", detail: "", usage: { windows, note: "" } } : UNKNOWN;
}

export const CLIS: Cli[] = [
  {
    id: "claude",
    name: "Claude",
    statusArgs: ["auth", "status"],
    signInArgs: ["auth", "login"],
    site: "https://code.claude.com/docs/en/setup",
    parse: parseClaude,
  },
  {
    id: "codex",
    name: "Codex",
    statusArgs: ["login", "status"],
    signInArgs: ["login"],
    site: "https://developers.openai.com/codex/cli",
    parse: parseCodex,
  },
  {
    id: "opencode",
    name: "OpenCode",
    statusArgs: ["auth", "list"],
    signInArgs: ["auth", "login"],
    site: "https://opencode.ai/docs/",
    parse: parseOpencode,
  },
  {
    id: "agy",
    name: "Antigravity",
    statusArgs: ["usage", "--json"],
    // No login subcommand: agy asks to sign in when it starts.
    signInArgs: [],
    site: "https://antigravity.google/docs/cli/",
    parse: parseAgy,
  },
];

/** The CLI with this id; throws for anything outside the fixed list. Test: test/main.test.ts */
export function findCli(id: unknown): Cli {
  const cli = CLIS.find((c) => c.id === id);
  if (!cli) throw new Error("Unknown CLI");
  return cli;
}
