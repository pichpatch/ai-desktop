// One answer from one named model, for reviews where every model counts. It has no fallback: a
// model that cannot answer is `not available` and the others go on (Issue #2).
import { type Deps, type Tokens } from "./engine";
import { choiceKey } from "./roles";
import type { Handle } from "./runner";

const RETRY_AFTER_MS = 15 * 60_000;

export interface Question {
  /** None for a brainstorm participant without a role. */
  role?: string;
  choice: ModelChoice;
  /** The model's own session in this command; a new one gets the role file and the project. */
  sessionId?: string;
  request: string;
  /** The whole task, for when the earlier session is gone. */
  full?: string;
  /** Where it works: its own checkout. */
  cwd: string;
}

export type Answer =
  | { reply: string; sessionId?: string; tokens: Tokens; usage?: TokenUse }
  | { unavailable: string; tokens: Tokens }
  | { stopped: true; tokens: Tokens };

/**
 * Asks one model once, trying again after one failure. `running` holds the live runs so that
 * Stop can end them. Side effects: runs the CLI, which uses quota. Test: test/team-command-run.test.ts
 */
export async function consult(
  deps: Deps,
  question: Question,
  running: Set<Handle>,
  cancelled: () => boolean,
  started: () => void = () => {},
): Promise<Answer> {
  const { role, choice } = question;
  const key = choiceKey(choice);
  const tokens: Tokens = {};
  const mark = deps.availability.get(key);
  if (mark) return { unavailable: mark.why, tokens };
  const ready = await deps.ready(choice.cli, choice);
  if (!ready.ok) return { unavailable: ready.why, tokens };
  let session = question.sessionId;
  let error = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    if (cancelled()) return { stopped: true, tokens };
    const resume = attempt === 0 ? question.sessionId : undefined;
    const intro = resume
      ? ""
      : [
          role ? deps.skills.roleFile(role, choice.cli) : "",
          `## Project\n${deps.project.name}, in ${question.cwd}\n${deps.project.brief}`.trim(),
          "You work in your own checkout. Do not edit files, commit or push.",
        ].filter(Boolean).join("\n\n");
    const task = resume ? question.request : (question.full ?? question.request);
    const who = role ? `\`${role}\` in the AI Desktop team` : "a participant in the AI Desktop team's discussion";
    const prompt = [`You are ${who}, running as the model ${choice.cli} · ${choice.model}.`, intro, task]
      .filter(Boolean)
      .join("\n\n");
    started();
    const handle = deps.run(
      { role: role ?? "participant", choice, prompt, sessionId: resume, cwd: question.cwd, extraDirs: [deps.skills.dir] },
      (update) => {
        if ("session" in update) session = update.session;
        if ("tokens" in update) Object.assign(tokens, { count: (update.total ? 0 : tokens.count ?? 0) + update.tokens, total: update.total });
      },
    );
    running.add(handle);
    const result = await handle.result;
    running.delete(handle);
    if (result.stopped) return { stopped: true, tokens };
    if (result.reply) return { reply: result.reply, sessionId: result.sessionId ?? session, tokens, usage: result.usage };
    if (result.limit) {
      const now = deps.availability.now();
      const until = result.limit.resetsAt ? Math.max(result.limit.resetsAt * 1000, now + 60_000) : now + RETRY_AFTER_MS;
      deps.availability.mark(key, until, "limit reached");
      return { unavailable: "limit reached", tokens };
    }
    error = result.error ?? "no reply";
  }
  deps.availability.mark(key, deps.availability.now() + RETRY_AFTER_MS, "failed twice");
  return { unavailable: `failed twice: ${error}`, tokens };
}
