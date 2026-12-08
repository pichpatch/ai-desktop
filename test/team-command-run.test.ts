// Commands end to end with a fake CLI and a fake GitHub: no real model or gh is used.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RunSpec, Update } from "../src/main/team/adapters";
import { CommandRunner, MAX_COMMAND_RUNS } from "../src/main/team/command-run";
import { saveCommand } from "../src/main/team/commands";
import { Availability, Engine, type Deps } from "../src/main/team/engine";
import type { Hub } from "../src/main/team/github";
import type { RunResult, StopWhy } from "../src/main/team/runner";
import { Store } from "../src/main/team/store";

type Answer = (RunResult & { updates?: Update[] }) | "hang";
type Behave = (spec: RunSpec, nth: number) => Answer;

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const say = (reply: string): Answer => ({ reply, sessionId: "s1" });
const reviewing = (spec: RunSpec) => spec.role === "issue-reviewer";
/** A team that writes the Issue, says no to pm's questions and accepts every review. */
const agreeable: Behave = (spec) => {
  if (spec.role === "po") return say("Created.\nIssue: #7");
  if (spec.role === "pm") return say("no");
  return say(reviewing(spec) || spec.role === "design-tester" ? "Fine.\nVerdict: accept" : "Written.");
};

function harness(
  behave: Behave,
  options: {
    missing?: string;
    body?: string;
    found?: () => number | undefined;
    find?: () => Promise<undefined> | undefined;
    noCommit?: boolean;
    ready?: () => boolean;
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
  const hub: Hub = {
    hasCommit: async () => !options.noCommit,
    missing: async () => options.missing ?? "",
    issue: async (_d, number) => ({ number, labels: ["draft"], body: options.body ?? "" }),
    findIssue: async () => (await options.find?.()) ?? options.found?.(),
    setReady: async (_d, number) => void events.push(`ready ${number}`),
    worktree: async (_d, path) => void events.push(`add ${path.split("-").at(-1)}`),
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
async function type(h: ReturnType<typeof harness>, name: string, input = "") {
  await h.runner.start(name, input);
  await h.idle();
}

/** Presses a button of the step bar. */
async function press(h: ReturnType<typeof harness>, action: string) {
  await h.runner.act(action);
  await h.idle();
}

describe("/issue (AC-11, AC-13)", () => {
  it("runs the default steps in order, then asks; review leads to ready and removes the checkouts", async () => {
    const h = harness(agreeable);
    await type(h, "issue", "add dark mode");
    expect(h.roles()).toEqual(["po", "design-lead", "pm", "tech-lead", "pm", "qa-lead"]);
    expect(h.view()).toMatchObject({ status: "waiting", waits: "ask", options: ["Review", "Keep draft"], issue: 7 });
    expect(h.calls[0].prompt).toContain("ai-desktop-run: run-1");
    expect(h.calls[1].prompt).toContain("The Issue is #7");
    expect(h.events).toEqual([]);
    await press(h, "option:0");
    expect(h.view().status).toBe("done");
    const reviewers = h.calls.slice(6);
    expect(reviewers.map((c) => `${c.role} ${c.choice.model}`)).toEqual(["issue-reviewer claude-fable-5-2", "issue-reviewer gpt-6.2-astra"]);
    // AC-28: each is told which model it is and works in its own checkout.
    expect(reviewers[1].prompt).toContain("running as the model codex · gpt-6.2-astra");
    expect(reviewers[0].cwd).not.toBe(reviewers[1].cwd);
    expect(h.events).toEqual(["add 1", "add 2", "ready 7", "remove 1", "remove 2"]);
  });

  it("keeps a draft when you say so", async () => {
    const h = harness(agreeable);
    await type(h, "issue", "idea");
    await press(h, "option:1");
    expect(h.view().status).toBe("done");
    expect(h.events).toEqual([]);
  });

  it.each([
    ["yes", true],
    ["no", false],
    ["hard to say", true],
  ])("IT-07 pm answers sensitive %s", async (answer, runs) => {
    const h = harness((spec, nth) => (spec.role === "pm" && spec.prompt.includes("secrets") ? say(answer) : agreeable(spec, nth)));
    await type(h, "issue", "idea");
    expect(h.roles().includes("cyber-security")).toBe(runs);
  });

  it.each([
    ["yes", true],
    ["no", false],
  ])("IT-18 pm answers new layout %s", async (answer, runs) => {
    const h = harness((spec, nth) => (spec.role === "pm" && spec.prompt.includes("wireframe") ? say(answer) : agreeable(spec, nth)));
    await type(h, "issue", "idea");
    expect(h.roles().includes("design-tester")).toBe(runs);
    expect(h.view().answers).toContainEqual({ key: "new-layout", yes: runs });
  });

  it("skips the parts an existing draft already has", async () => {
    const h = harness(agreeable, { body: "## Progress\n- [x] PO\n- [x] Design\n- [ ] Technical\n" });
    await type(h, "issue", "#7");
    // No po, design-lead or wireframe question: those parts are ticked.
    expect(h.roles()).toEqual(["tech-lead", "pm", "qa-lead"]);
  });

  it("asks for the input when typed alone", async () => {
    const h = harness(agreeable);
    await type(h, "issue");
    expect(h.view()).toMatchObject({ status: "waiting", waits: "input" });
    expect(h.runner.message("add dark mode")).toBe(true);
    await h.idle();
    expect(h.calls[0].prompt).toContain("add dark mode");
  });
});

describe("starting and stopping (AC-07, AC-09, AC-15, SEC-1)", () => {
  it("IT-04 starts nothing for an unknown command, a second one, or /implement in a reply", async () => {
    const h = harness(() => say("/issue now\n/implement #3"));
    await type(h, "nothing");
    expect(h.chat()).toContain("There is no command /nothing.");
    h.engine.send("what next?");
    await h.engine.settled();
    expect(h.roles()).toEqual(["pm"]);
    expect(h.runner.view()).toBeUndefined();
    const busy = harness(() => "hang");
    await type(busy, "issue", "a");
    await type(busy, "issue", "b");
    expect(busy.chat()).toContain("/issue is still running");
    expect(busy.calls).toHaveLength(1);
  });

  it("IT-03 shows no-model when every model of a role is signed out, and Try again continues", async () => {
    let signedIn = false;
    let asked = 0;
    // po's check passes; tech-lead's models are signed out until you sign in.
    const h = harness(agreeable, { ready: () => ++asked === 1 || signedIn });
    await type(h, "issue", "#7");
    expect(h.view()).toMatchObject({ status: "no-model", blocked: true });
    expect(h.notes).toContain("/issue: no model is available");
    signedIn = true;
    h.engine.tryAgain();
    await h.idle();
    expect(h.view()).toMatchObject({ status: "waiting", waits: "ask" });
  });

  it("takes turns in the project folder when there is no commit to check out", async () => {
    const h = harness(agreeable, { noCommit: true });
    await type(h, "review-issue", "#3");
    expect(h.calls.map((c) => c.cwd)).toEqual([h.root, h.root]);
    expect(h.events).toEqual(["ready 3"]);
  });

  it("starts no role call that was still waiting for gh when you pressed Stop", async () => {
    let release!: () => void;
    let held = false;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const h = harness(agreeable, { find: () => (held ? gate.then(() => undefined) : undefined) });
    held = true;
    await type(h, "issue", "idea");
    await press(h, "stop");
    release();
    await h.idle();
    h.engine.send("@qa hello");
    await h.engine.settled();
    expect(h.roles()).toEqual(["qa"]);
    expect(h.view().status).toBe("stopped");
  });

  it("ignores Close while a command runs, and drops a saved command it could not have written", async () => {
    const h = harness((spec, nth) => (spec.role === "po" ? "hang" : agreeable(spec, nth)));
    await type(h, "issue", "idea");
    await press(h, "close");
    expect(h.view().status).toBe("running");
    h.runner.shutdown();
    h.engine.shutdown();
    const file = join(h.sessionDir, "command.yaml");
    writeFileSync(file, readFileSync(file, "utf8").replace(/^worktrees: \[\]$/m, "worktrees: [/etc/not-a-worktree]"));
    const again = h.start();
    expect(again.runner.view()).toBeUndefined();
    expect(again.engine.view().chat.at(-1)!.text).toContain("could not be read");
  });

  it("reads a draft's ticked parts also when you give its number after the question", async () => {
    const h = harness(agreeable, { body: "- [x] PO\n" });
    await type(h, "issue");
    h.runner.message("#7");
    await h.idle();
    expect(h.roles()[0]).toBe("design-lead");
  });

  it("IT-11 says what is missing and runs nothing", async () => {
    const h = harness(agreeable, { missing: "This repository has no GitHub remote." });
    await type(h, "issue", "idea");
    expect(h.chat()).toContain("/issue did not start. This repository has no GitHub remote.");
    expect(h.calls).toEqual([]);
    expect(h.runner.view()).toBeUndefined();
  });

  it("says so at start when a review has only 1 model registered", async () => {
    const h = harness(agreeable);
    h.engine.setModels("issue-reviewer", [{ cli: "claude", model: "m", effort: "" }]);
    await type(h, "review-issue", "#3");
    expect(h.chat()).toContain("Register at least 2 models for issue-reviewer");
    expect(h.calls).toEqual([]);
  });

  it("Pause then Stop ends the running role and frees the session", async () => {
    const h = harness(agreeable);
    const first = h.start((spec, nth) => {
      if (spec.role !== "po") return agreeable(spec, nth);
      return "hang";
    });
    await first.runner.start("issue", "idea");
    await h.idle();
    await first.runner.act("pause");
    expect(first.runner.view()!.status).toBe("paused");
    await first.runner.act("stop");
    await h.idle();
    expect(first.runner.view()!.status).toBe("stopped");
    expect(first.engine.view().queued).toBe(0);
  });

  it("a paused command keeps the finished reply and goes on at the next step", async () => {
    let end!: () => void;
    const h = harness(agreeable);
    const gate = new Promise<void>((resolve) => (end = resolve));
    const slow = h.start(agreeable);
    const run = slow.deps.run;
    slow.deps.run = (spec, onUpdate) => {
      const handle = run(spec, onUpdate);
      return spec.role === "po" ? { ...handle, result: gate.then(() => handle.result) } : handle;
    };
    await slow.runner.start("issue", "idea");
    await h.idle();
    await slow.runner.act("pause");
    end();
    await h.idle();
    expect(h.roles()).toEqual(["po"]);
    expect(slow.runner.view()).toMatchObject({ status: "paused", issue: 7 });
    await slow.runner.act("resume");
    await h.idle();
    expect(h.roles()).toEqual(["po", "design-lead", "pm", "tech-lead", "pm", "qa-lead"]);
  });

  it("IT-05 is paused after a quit and resumes at the same step without redoing step 1", async () => {
    const h = harness((spec, nth) => (spec.role === "design-lead" ? "hang" : agreeable(spec, nth)));
    await type(h, "issue", "idea");
    h.runner.shutdown();
    h.engine.shutdown();
    await h.idle();
    h.calls.length = 0;
    const again = h.start(agreeable);
    expect(again.runner.view()).toMatchObject({ status: "paused", issue: 7 });
    expect(h.calls).toEqual([]);
    await again.runner.act("resume");
    await h.idle();
    expect(h.roles()).toEqual(["design-lead", "pm", "tech-lead", "pm", "qa-lead"]);
  });

  it("IT-20 finds the Issue made before a quit by its run line, so there is no second one", async () => {
    let made: number | undefined;
    const h = harness((spec, nth) => (spec.role === "po" ? "hang" : agreeable(spec, nth)), { found: () => made });
    await type(h, "issue", "idea");
    h.runner.shutdown();
    h.engine.shutdown();
    await h.idle();
    made = 9;
    h.calls.length = 0;
    const again = h.start((spec, nth) => (spec.role === "po" ? say("It was already there.") : agreeable(spec, nth)));
    await again.runner.act("resume");
    await h.idle();
    expect(again.runner.view()!.issue).toBe(9);
    expect(h.calls.filter((c) => c.role === "po")).toHaveLength(1);
    expect(h.roles()[1]).toBe("design-lead");
  });
});

describe("/review-issue (AC-12, AC-14, AC-16)", () => {
  const concerns = (part: string): Answer => say(`Part: ${part}\nThis is missing.\nVerdict: concerns`);

  it("IT-08 stops at the round limit after 3 rounds; only your pass sets the label", async () => {
    const h = harness((spec, nth) => (reviewing(spec) ? concerns("Technical") : agreeable(spec, nth)));
    await type(h, "review-issue", "#3");
    expect(h.view()).toMatchObject({ status: "round-limit", round: "round 3 of 3" });
    expect(h.roles().filter((r) => r === "issue-reviewer")).toHaveLength(6);
    expect(h.roles().filter((r) => r === "tech-lead")).toHaveLength(2);
    expect(h.roles().at(-1)).toBe("pm");
    expect(h.events.filter((e) => e.startsWith("ready"))).toEqual([]);
    await press(h, "pass");
    expect(h.view().status).toBe("done");
    expect(h.events).toContain("ready 3");
  });

  it("resumes each reviewer's own session in the next round with what changed", async () => {
    let round = 0;
    const h = harness((spec, nth) => {
      if (!reviewing(spec)) return say(spec.role === "tech-lead" ? "I added the limit." : "ok");
      round++;
      return { reply: round <= 2 ? "Part: Technical\nx\nVerdict: concerns" : "Verdict: accept", sessionId: `r${spec.choice.cli}` };
    });
    await type(h, "review-issue", "#3");
    const second = h.calls.filter(reviewing)[2];
    expect(second.sessionId).toBe("rclaude");
    expect(second.prompt).toContain("I added the limit.");
    expect(second.prompt).not.toContain("ROLE FILE");
    expect(h.view().status).toBe("done");
  });

  it("IT-09 does not pass with one answer; Try again continues when the model is back", async () => {
    let limited = true;
    const h = harness((spec, nth) => (spec.choice.cli === "codex" && limited ? { limit: {} } : agreeable(spec, nth)));
    await type(h, "review-issue", "#3");
    expect(h.view()).toMatchObject({ status: "too-few-answers", unavailable: ["codex · gpt-6.2-astra"] });
    expect(h.events.filter((e) => e.startsWith("ready"))).toEqual([]);
    limited = false;
    await press(h, "try-again");
    expect(h.view().status).toBe("done");
    // The model that had answered is not asked again.
    expect(h.calls.filter((c) => c.choice.cli === "claude")).toHaveLength(1);
    expect(h.events).toContain("ready 3");
  });

  it("IT-10 asks once for a missing verdict, then counts concerns", async () => {
    const h = harness((spec, nth) => (reviewing(spec) ? say("Looks odd.") : agreeable(spec, nth)));
    await type(h, "review-issue", "#3");
    const first = h.calls.filter(reviewing).filter((c) => c.choice.cli === "claude");
    expect(first[1].prompt).toContain("End your reply with exactly");
    expect(h.view().status).toBe("round-limit");
  });

  it("IT-19 sends concerns about two parts to both owners in turn", async () => {
    let asked = 0;
    const h = harness((spec, nth) => {
      if (!reviewing(spec)) return say("fixed");
      asked++;
      if (asked > 2) return say("Verdict: accept");
      return concerns(spec.choice.cli === "claude" ? "QA Preparation" : "Technical");
    });
    await type(h, "review-issue", "#3");
    expect(h.roles().filter((r) => r !== "issue-reviewer")).toEqual(["tech-lead", "qa-lead"]);
    expect(h.view().status).toBe("done");
  });

  it("waits when a fixer says you are needed, and passes your answer on", async () => {
    let fixed = 0;
    const h = harness((spec) => {
      if (reviewing(spec)) return fixed < 2 ? concerns("Technical") : say("Verdict: accept");
      fixed++;
      return say(fixed === 1 ? "Needs owner: which database?" : "done");
    });
    await type(h, "review-issue", "#3");
    expect(h.view()).toMatchObject({ status: "waiting", waits: "owner", why: "which database?" });
    expect(h.runner.message("SQLite")).toBe(true);
    await h.idle();
    expect(h.calls.filter((c) => c.role === "tech-lead")[1].prompt).toContain("SQLite");
    expect(h.view().status).toBe("done");
  });

  it("IT-12 waits before the 61st run and restarts the count on Continue", async () => {
    const h = harness((spec) => say("ok"));
    const steps = Array.from({ length: 20 }, () => "  - {role: [po, tech-lead, qa-lead, design-lead], do: x}").join("\n");
    saveCommand(join(h.root, "commands"), "long", `name: long\nabout: many runs\nsteps:\n${steps}\n`);
    await h.runner.start("long", "");
    await h.idle();
    expect(h.calls).toHaveLength(MAX_COMMAND_RUNS);
    expect(h.view()).toMatchObject({ status: "waiting", waits: "ceiling" });
    await press(h, "continue");
    expect(h.calls).toHaveLength(80);
    expect(h.view().status).toBe("done");
  });
});

describe("what a command records (AC-17, AC-31, AC-32)", () => {
  const SECRET = "SECRET-WORDS";

  it("logs the listed events without any prompt or reply text, and notifies in fixed words", async () => {
    const h = harness((spec) => say(reviewing(spec) ? `${SECRET}\nVerdict: accept` : SECRET));
    await type(h, "review-issue", "#3");
    expect(h.log().map((l) => l.event)).toEqual(["command.start", "step.start", "round.end", "step.end", "command.stop"]);
    expect(JSON.stringify(h.log())).not.toContain(SECRET);
    expect(h.notes).toEqual(["/review-issue is done"]);
  });

  it("counts tokens, pay-as-you-go apart, running totals once, and says when some are unknown", async () => {
    let round = 0;
    const h = harness((spec) => {
      if (!reviewing(spec)) return say("fixed");
      round++;
      const verdict = round <= 2 ? "Part: Design\nVerdict: concerns" : "Verdict: accept";
      const tokens: Update = spec.choice.cli === "codex" ? { tokens: 100 * Math.ceil(round / 2), total: true } : { tokens: 1000 };
      return { reply: verdict, sessionId: spec.choice.cli, updates: [tokens] };
    });
    await type(h, "review-issue", "#3");
    expect(h.view().tokens).toBe("2,000 tokens · [api] 200 · some unknown");
  });

  it("names no model's reply in the notification when it waits", async () => {
    const h = harness((spec, nth) => (spec.role === "po" ? say(`Needs owner: ${SECRET}`) : agreeable(spec, nth)));
    await type(h, "issue", "idea");
    expect(h.notes).toEqual(["/issue: waiting for the owner"]);
  });
});
