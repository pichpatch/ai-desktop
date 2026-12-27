// Runs one CLI for one role call and follows its JSON lines. Each run leads its own process
// group, so stopping it also stops what it started.
import { type ChildProcess, spawn } from "node:child_process";
import { launch, OWN_GROUP, signalChild } from "../process";
import { commandFor, LIMIT, readEvent, type RunSpec, type Update } from "./adapters";

export type StopWhy = "stop" | "switch" | "quit" | "interrupt";

export interface RunResult {
  /** The final reply; present only when the turn ended well. */
  reply?: string;
  sessionId?: string;
  limit?: { resetsAt?: number };
  /** The context size at the last request, when the CLI says. */
  context?: number;
  /** The model's context window in tokens, when the CLI says. */
  window?: number;
  /** The CLI compacted the session. */
  compacted?: { pre: number; post: number };
  /** Tokens this run read and wrote, when they are known. */
  usage?: TokenUse;
  /** Why there is no reply. */
  error?: string;
  stopped?: StopWhy;
}

export interface Handle {
  result: Promise<RunResult>;
  stop(why: StopWhy): void;
}

const KILL_AFTER_MS = 2000;
// A single line longer than this is dropped, so a run cannot use up the memory.
const LINE_MAX = 20_000_000;
const running = new Set<{ child: ChildProcess; why?: StopWhy }>();

/** Kills every run at once; used when the app quits. Test: test/team-files.test.ts */
export function stopAllRuns(): void {
  for (const run of running) {
    run.why = "quit";
    signalChild(run.child, "SIGKILL");
  }
}

/**
 * Starts a role run. Side effects: starts the CLI with full permissions in `spec.cwd`, which
 * uses quota. `onUpdate` gets the progress as it arrives. `secret` is the API key the run was
 * given: when the CLI repeats it, `[key]` replaces it before anything else gets the text. This is
 * best effort; a reworded or split-up key is not caught. Test: test/team-files.test.ts
 */
export function runCli(binary: string, spec: RunSpec, env: NodeJS.ProcessEnv, onUpdate: (update: Update) => void, secret?: string): Handle {
  const { args, stdin, env: extra } = commandFor(spec);
  // OpenCode 2 believes PWD over the folder it is started in, and ours names another one.
  const whole = { ...env, ...extra, PWD: spec.cwd };
  const program = launch(binary, args, whole);
  const child = spawn(program.file, program.args, { cwd: spec.cwd, env: whole, stdio: ["pipe", "pipe", "pipe"], ...OWN_GROUP });
  const run: { child: ChildProcess; why?: StopWhy } = { child };
  running.add(run);
  let force: ReturnType<typeof setTimeout> | undefined;

  const result = new Promise<RunResult>((resolve) => {
    let rest = "";
    let errors = "";
    let text = "";
    let live = "";
    let sessionId: string | undefined;
    let done: string | undefined;
    let failed: string | undefined;
    let limit: { resetsAt?: number } | undefined;
    let ended = false;
    let context: number | undefined;
    let window: number | undefined;
    let compacted: { pre: number; post: number } | undefined;

    const hide = (value: string) => (secret ? value.split(secret).join("[key]") : value);
    // Text still arriving may end in the first half of the key.
    const arriving = (value: string) => {
      const clean = hide(value);
      for (let n = Math.min((secret?.length ?? 0) - 1, clean.length); n >= 4; n--) {
        if (clean.endsWith(secret!.slice(0, n))) return clean.slice(0, -n);
      }
      return clean;
    };

    const take = (line: string) => {
      let updates: Update[];
      try {
        // Hidden as the line is read, before any text of it is cut or kept.
        const event = JSON.parse(line, secret ? (_key, value) => (typeof value === "string" ? hide(value) : value) : undefined);
        updates = readEvent(spec.choice.cli, event);
      } catch {
        return;
      }
      for (const update of updates) {
        if ("delta" in update) {
          live = update.start ? update.delta : live + update.delta;
          try {
            if (live) onUpdate({ live: arriving(live) });
          } catch {
            // as below
          }
          continue;
        }
        if ("session" in update) {
          if (update.session === sessionId) continue;
          sessionId = update.session;
        } else if ("text" in update) text = update.replace ? update.text : text + update.text;
        else if ("done" in update) done = update.done;
        else if ("failed" in update) failed = update.failed;
        else if ("limit" in update) limit = { ...limit, ...update.limit };
        else if ("context" in update) context = update.context;
        else if ("compacted" in update) compacted = update.compacted;
        // The role's own model; a helper's can differ. A reply can name it with a date added.
        else if ("windows" in update) {
          const own = Object.entries(update.windows).find(([model]) => model.startsWith(spec.choice.model))?.[1];
          window = own ?? Math.max(...Object.values(update.windows));
        }
        try {
          // agy sends its reply in small pieces, and a key can span two: pass on the whole so far.
          onUpdate("text" in update && (secret || spec.choice.cli === "agy") ? { text: arriving(text), replace: true } : update);
        } catch {
          // Recording progress failed (a damaged file); it must not take the app down.
        }
      }
    };

    const finish = (code: number | null) => {
      if (ended) return;
      ended = true;
      clearTimeout(force);
      running.delete(run);
      if (rest) take(rest);
      if (run.why) return resolve({ stopped: run.why });
      // OpenCode has no closing event: it ends well when it exits well.
      const clean = spec.choice.cli === "opencode" ? code === 0 && !failed && !limit : done !== undefined;
      const reply = clean ? hide((done || text).trim()) : "";
      const session = sessionId ? { sessionId } : {};
      const extra = { ...(context === undefined ? {} : { context }), ...(window === undefined ? {} : { window }) };
      // A compaction has no reply of its own: it worked when the CLI said it compacted.
      if (compacted && !limit) return resolve({ reply: reply || "", compacted, ...extra, ...session });
      if (reply) return resolve({ reply, ...extra, ...session });
      if (limit || LIMIT.test(errors)) return resolve({ limit: limit ?? {}, ...session });
      resolve({ error: hide(failed ?? `ended with code ${code} without a reply`), ...session });
    };

    child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop()!;
      if (rest.length > LINE_MAX) rest = "";
      lines.forEach(take);
    });
    // Kept only to recognise a limit; it is never shown or saved.
    child.stderr!.setEncoding("utf8").on("data", (chunk: string) => (errors = (errors + chunk).slice(-4000)));
    child.stdin!.on("error", () => {});
    child.stdin!.end(stdin);
    child.on("error", (error) => {
      failed = error.message;
      finish(-1);
    });
    child.on("close", finish);
    // A program left behind by the agent can hold the pipes open; do not wait for it.
    child.on("exit", (code) => {
      // After a stop, also end whatever ignored the polite signal; done at once, while the group id is still ours.
      if (run.why) signalChild(child, "SIGKILL");
      setTimeout(() => {
        child.stdout!.destroy();
        child.stderr!.destroy();
        finish(code);
      }, 2000).unref();
    });
  });

  return {
    result,
    stop(why) {
      if (!running.has(run) || run.why) return;
      run.why = why;
      signalChild(child, "SIGTERM");
      force = setTimeout(() => signalChild(child, "SIGKILL"), KILL_AFTER_MS);
    },
  };
}
