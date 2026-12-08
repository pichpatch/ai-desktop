// A role's models: checking the owner's list, the [api] label, and which are away.

export type AgentCli = "claude" | "codex" | "opencode";

export interface ModelChoice {
  cli: AgentCli;
  model: string;
  effort: string;
}

/** What a CLI says about itself before a run. */
export interface CliCheck {
  state: CliState;
  detail: string;
  /** OpenCode providers that are signed in with a subscription. */
  oauth: string[];
}

const CLIS: readonly string[] = ["claude", "codex", "opencode"];
const EFFORTS: readonly string[] = ["", "minimal", "low", "medium", "high", "xhigh", "max"];
// Starts with a letter or digit, so it can never be read as an option by a CLI.
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;
const AWAY_MS = 15 * 60_000;

/** The identity of a model entry: sessions and availability are kept per CLI and model. Test: test/models.test.ts */
export function modelKey(choice: ModelChoice): string {
  return `${choice.cli} · ${choice.model}`;
}

/** A model list from the window, with only the known fields; throws when it is not usable. Test: test/models.test.ts */
export function cleanModels(list: unknown): ModelChoice[] {
  if (!Array.isArray(list) || list.length > 10) throw new Error("Not a model list");
  const clean = list.map((entry): ModelChoice => {
    const { cli, model, effort } = (entry ?? {}) as ModelChoice;
    if (!CLIS.includes(cli)) throw new Error("Unknown CLI");
    if (typeof model !== "string" || !MODEL.test(model)) throw new Error("Not a model name");
    if (cli === "opencode" && !model.includes("/")) throw new Error("An OpenCode model is written provider/model");
    if (!EFFORTS.includes(effort)) throw new Error("Unknown effort");
    return { cli, model, effort };
  });
  if (new Set(clean.map(modelKey)).size !== clean.length) throw new Error("That model is already in the list");
  return clean;
}

const PROVIDERS: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  "github-copilot": "GitHub Copilot",
};

/**
 * Whether a run on this model is billed per use. For OpenCode, its Go plan, its free models
 * and subscription logins are not; everything else is taken to be. Test: test/models.test.ts
 */
export function isApi(choice: ModelChoice, check: CliCheck | undefined): boolean {
  if (choice.cli === "codex") return check?.detail === "API key";
  if (choice.cli === "claude") return /api/i.test(check?.detail ?? "");
  const provider = choice.model.split("/")[0];
  if (provider === "opencode-go" || choice.model.endsWith("-free")) return false;
  return !check?.oauth.includes(PROVIDERS[provider] ?? provider);
}

/** The providers `opencode auth list` shows as subscription logins. Test: test/models.test.ts */
export function opencodeOauth(output: string): string[] {
  const text = output.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
  return [...text.matchAll(/^●\s+(.+?)\s+oauth\s*$/gm)].map((m) => m[1]);
}

/** Models that are not available for a while. Kept in memory: a restart tries them again. */
export class Unavailable {
  private times = new Map<string, number>();

  /** Keeps a model away until `until`, or for 15 minutes. Side effect: remembers it. Test: test/models.test.ts */
  mark(key: string, now: number, until?: number): void {
    this.times.set(key, until && until > now ? until : now + AWAY_MS);
  }

  /** When the model is back, or undefined when it can be used now. Test: test/models.test.ts */
  until(key: string, now: number): number | undefined {
    const until = this.times.get(key);
    return until !== undefined && until > now ? until : undefined;
  }

  /** Lets these models be tried again. Side effect: forgets their times. Test: test/models.test.ts */
  clear(keys: string[]): void {
    for (const key of keys) this.times.delete(key);
  }
}
