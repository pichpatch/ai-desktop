// A session with a fake CLI and a fake GitHub for the command tests: no real model or gh is used.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import type { RunSpec, Update } from "../src/main/team/adapters";
import { CommandRunner } from "../src/main/team/command-run";
import { Availability, Engine, type Deps } from "../src/main/team/engine";
import type { Hub, Pr } from "../src/main/team/github";
import type { RunResult, StopWhy } from "../src/main/team/runner";
import { Store } from "../src/main/team/store";

export type Answer = (RunResult & { updates?: Update[] }) | "hang";
export type Behave = (spec: RunSpec, nth: number) => Answer;

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

export const say = (reply: string): Answer => ({ reply, sessionId: "s1" });
/** A run that is asked for a verdict: a review, by a role or by a fresh reviewer. */
export const reviewing = (spec: RunSpec) => spec.prompt.includes("`Verdict: accept` or `Verdict: concerns`");
/** A yes or no question of the app to the lead role. */
export const judging = (spec: RunSpec) => spec.role === "dev" && /yes or no/.test(spec.prompt.split("## Your task now").at(-1)!);
/** A team that writes the Issue, says no to the app's questions and accepts every review. */
export const agreeable: Behave = (spec) => {
  if (spec.role === "dev" && spec.prompt.includes("Confirm the requirement")) return say("Created.\nIssue: #7");
  if (judging(spec)) return say("no");
  return say(reviewing(spec) ? "Fine.\nVerdict: accept" : "Written.");
};

export function harness(
  behave: Behave,
  options: {
    missing?: string;
    body?: string;
    found?: () => number | undefined;
    find?: () => Promise<undefined> | undefined;
    noCommit?: boolean;
    /** Whether a name such as shop.test resolves to this machine. */
    resolveLocal?: (host: string) => Promise<boolean>;
    ready?: () => boolean;
    labels?: string[];
    pr?: Partial<Pr>;
    unpushed?: () => boolean;
    /** The branch checkout is never really there. */
    lose?: boolean;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "ai-desktop-run-"));
  dirs.push(root);
  const store = new Store(root);
  const project = store.createProject("Demo", "A demo", root);
  const session = store.createSession(project);
  const sessionDir = store.sessionDir(project, session);
  const calls: RunSpec[] = [];
  const events: string[] = [];
  const notes: string[] = [];
  let labels = options.labels ?? ["draft"];
  const body = options.body ?? "";
  const pr: Pr = { body: "Purpose: demo\nAC-1 works\nQA: passed", number: 11, branch: "", head: "aaaaaaa1", closes: [7], files: ["src/main.ts"], fork: false, draft: true, ...options.pr };
  const hub: Hub = {
    hasCommit: async () => !options.noCommit,
    missing: async () => options.missing ?? "",
    issue: async (_d, number) => ({ number, labels, body }),
    findIssue: async () => (await options.find?.()) ?? options.found?.(),
    transition: async (_d, _n, from, to) => { labels = labels.filter(l => l !== from).concat(to); events.push(to); },
    setReady: async (_d, number) => {
      labels = ["ready-to-implement"];
      events.push(`ready ${number}`);
    },
    worktree: async (_d, path) => void events.push(`add ${path.split("-").at(-1)}`),
    newBranch: async (_d, path, branch) => {
      if (!options.lose) mkdirSync(path, { recursive: true });
      pr.branch = branch;
      events.push("branch");
    },
    openBranch: async (_d, path) => {
      mkdirSync(path, { recursive: true });
      events.push("open branch");
    },
    unpushed: async () => options.unpushed?.() ?? false,
    removeIfClean: async () => {
      events.push("remove work");
      return true;
    },
    pr: async () => ({ ...pr }),
    defaultBranch: async () => "main",
    findPr: async () => undefined,
    markReady: async (_d, number) => void events.push(`pr ready ${number}`),
    removeWorktree: async (_d, path) => void events.push(`remove ${path.split("-").at(-1)}`),
  };
  let ids = 0;
  const start = (run: Behave = behave) => {
    const deps: Deps = {
      store,
      sessionDir,
      project: { name: "Demo", brief: "A demo", directory: root },
      skills: { dir: join(root, "skills"), roleFile: (role) => `ROLE FILE OF ${role}` },
      ready: async () => (options.ready?.() === false ? { ok: false, why: "signed out" } : { ok: true, why: "" }),
      api: (choice) => choice.cli === "codex",
      gitState: async () => "",
      availability: new Availability(),
      lock: (_dir, task) => task(),
      changed: () => {},
      run: (spec, onUpdate) => {
        calls.push(spec);
        const answer = run(spec, calls.length);
        if (answer === "hang") {
          let end!: (result: RunResult) => void;
          const result = new Promise<RunResult>((resolve) => (end = resolve));
          return { result, stop: (why: StopWhy) => end({ stopped: why }) };
        }
        for (const update of answer.updates ?? []) onUpdate(update);
        return { result: Promise.resolve(answer), stop: () => {} };
      },
    };
    const engine = new Engine(deps);
    const runner = new CommandRunner({
      engine,
      team: deps,
      hub,
      commandsDir: join(root, "commands"),
      notify: (text) => notes.push(text),
      newId: () => `run-${++ids}`,
      resolveLocal: options.resolveLocal ?? (async () => true),
    });
    return { engine, runner, deps };
  };
  const first = start();
  /** Until no new run and no new file has appeared for a while. */
  const idle = async () => {
    const size = () => `${calls.length} ${events.length} ${readdirSync(sessionDir).map((f) => statSync(join(sessionDir, f)).mtimeMs).join()}`;
    for (let before = "", quiet = 0; quiet < 4; ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      const now = size();
      quiet = now === before ? quiet + 1 : 0;
      before = now;
    }
  };
  return {
    ...first,
    root,
    pr,
    sessionDir,
    calls,
    events,
    notes,
    start,
    idle,
    roles: () => calls.map((c) => c.role),
    view: () => first.runner.view()!,
    chat: () => first.engine.view().chat.map((e) => `${e.from}: ${e.text}`).join("\n"),
    log: () => {
      const name = readdirSync(sessionDir).find((f) => f.endsWith(".log"))!;
      return readFileSync(join(sessionDir, name), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    },
  };
}

/** Types a command and waits until it waits for the owner or ends. */
export async function type(h: ReturnType<typeof harness>, name: string, input = "") {
  await h.runner.start(name, input);
  await h.idle();
}

/** Presses a button of the step bar. */
export async function press(h: ReturnType<typeof harness>, action: string) {
  await h.runner.act(action);
  await h.idle();
}
