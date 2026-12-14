// The role engine with a fake CLI runner. No real model, CLI or GitHub is used.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import type { RunSpec, Update } from "../src/main/team/adapters";
import { Availability, Engine, type Deps } from "../src/main/team/engine";
import type { RunResult, StopWhy } from "../src/main/team/runner";
import { Store } from "../src/main/team/store";

type Answer = (RunResult & { updates?: Update[] }) | "hang";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** A project and session in a temporary app folder, with a scripted runner. */
function harness(behave: (spec: RunSpec, nth: number) => Answer) {
  const root = mkdtempSync(join(tmpdir(), "ai-desktop-team-"));
  dirs.push(root);
  const store = new Store(root);
  const project = store.createProject("Demo App", "A small demo", root);
  const session = store.createSession(project);
  const calls: RunSpec[] = [];
  const signedOut = new Set<string>();
  let clock = 1_000_000;
  const availability = new Availability(() => clock);
  const deps: Deps = {
    store,
    sessionDir: store.sessionDir(project, session),
    project: { name: "Demo App", brief: "A small demo", directory: root },
    skills: { dir: join(root, "skills"), roleFile: (role) => `ROLE FILE OF ${role}` },
    ready: async (cli) => (signedOut.has(cli) ? { ok: false, why: "signed out" } : { ok: true, why: "" }),
    api: (choice) => choice.model.startsWith("anthropic/"),
    gitState: async () => "GIT STATE",
    availability,
    lock: (_dir, run) => run(),
    changed: () => {},
    run: (spec, onUpdate) => {
      calls.push(spec);
      const answer = behave(spec, calls.length);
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
  return {
    engine,
    deps,
    calls,
    signedOut,
    store,
    project,
    session,
    advance: (ms: number) => (clock += ms),
    roles: () => calls.map((c) => c.role),
    texts: () => engine.view().chat.map((e) => `${e.from}: ${e.text}`),
    notices: () => engine.view().chat.filter((e) => e.kind === "notice").map((e) => e.text),
  };
}

const say = (reply: string): Answer => ({ reply, sessionId: "s" });

describe("routing (AC-01, AC-02)", () => {
  it("AC-01 sends a message with no @ to pm and labels the reply with role and model", async () => {
    const h = harness(() => say("hello"));
    h.engine.send("what is next?");
    await h.engine.settled();
    expect(h.roles()).toEqual(["pm"]);
    const reply = h.engine.view().chat.at(-1)!;
    expect(reply).toMatchObject({ from: "pm", text: "hello", model: "opencode · opencode-go/deepseek-v4.1-flash" });
  });

  it("AC-01 sends @role to that role and runs nothing for an unknown one", async () => {
    const h = harness(() => say("ok"));
    h.engine.send("@dev fix it");
    h.engine.send("@nobody fix it");
    await h.engine.settled();
    expect(h.roles()).toEqual(["dev"]);
    expect(h.notices().join("\n")).toContain("no role named nobody");
  });

  it("AC-02 runs the asked role, then the asker again with the answer, and logs both sides", async () => {
    const h = harness((spec, nth) => say(nth === 1 ? "On it.\n\n@dev: add a button" : nth === 2 ? "button added" : "all done"));
    h.engine.send("add a button");
    await h.engine.settled();
    expect(h.roles()).toEqual(["pm", "dev", "pm"]);
    expect(h.calls[2].prompt).toContain("button added");
    const log = parse(readFileSync(join(h.deps.sessionDir, "pm-to-dev.yaml"), "utf8"));
    expect(log).toEqual([expect.objectContaining({ request: "add a button", answer: "button added" })]);
  });

  it("AC-02 refuses @devops from an agent, and a call the role may not make", async () => {
    const h = harness((spec) => say(spec.role === "pm" ? "@devops: deploy" : "@dev: help"));
    h.engine.send("ship it");
    h.engine.send("@qa check");
    await h.engine.settled();
    expect(h.roles()).toEqual(["pm", "qa"]);
    expect(h.notices()).toEqual([expect.stringContaining("devops"), expect.stringContaining("qa may not ask dev")]);
  });

  it("IT-01 AC-02 stops at 10 runs for one message and asks; Continue goes on", async () => {
    const h = harness((spec) => say(spec.role === "pm" ? "@dev: again" : "done again"));
    h.engine.send("loop");
    await h.engine.settled();
    expect(h.calls).toHaveLength(10);
    expect(h.engine.view().waiting?.kind).toBe("limit");
    h.engine.proceed();
    await h.engine.settled();
    expect(h.calls).toHaveLength(20);
  });

  it("AC-02 never goes past 3 levels", async () => {
    const h = harness((spec) => say(spec.role === "pm" ? "@dev: a" : spec.role === "dev" ? "@junior-dev: b" : "@dev: c"));
    h.engine.send("deep");
    await h.engine.settled();
    expect(h.notices().join("\n")).toContain("3 levels");
  });

  it("lets a new message run while another one is waiting for you", async () => {
    const h = harness((spec) => say(spec.role === "pm" ? "@dev: again" : "ok"));
    h.engine.send("loop");
    await h.engine.settled();
    h.engine.send("@qa look");
    await h.engine.settled();
    expect(h.roles().at(-1)).toBe("qa");
    expect(h.engine.view().waiting?.kind).toBe("limit");
    h.engine.stop();
    expect(h.engine.view().waiting).toBeUndefined();
  });
});

describe("sessions and prompts", () => {
  it("starts with the role file, then resumes and sends only what is new", async () => {
    const h = harness(() => ({ reply: "ok", sessionId: "abc" }));
    h.engine.send("@dev first task");
    await h.engine.settled();
    h.engine.send("@dev second task");
    await h.engine.settled();
    expect(h.calls[0].sessionId).toBeUndefined();
    expect(h.calls[0].prompt).toContain("ROLE FILE OF dev");
    expect(h.calls[1].sessionId).toBe("abc");
    expect(h.calls[1].prompt).not.toContain("ROLE FILE");
    expect(h.calls[1].prompt).not.toContain("first task");
    expect(h.calls[1].prompt).toContain("second task");
  });

  it("gives a reviewer no conversation and no saved session", async () => {
    const h = harness(() => say("fine"));
    h.engine.send("@dev the secret conversation");
    await h.engine.settled();
    h.engine.send("@code-reviewer review it");
    h.engine.send("@code-reviewer review again");
    await h.engine.settled();
    expect(h.roles()).toEqual(["dev"]);
    expect(h.notices().at(-1)).toContain("fresh reviewer");
  });
});

describe("user-selected models", () => {
  it("keeps the role session for same AI model changes and direct turns", async () => {
    const h = harness((spec,n) => ({reply: n === 2 ? "ready" : "ok", sessionId:"s1"}));
    h.engine.talk("dev");
    h.engine.send("first");
    await h.engine.settled();
    await h.engine.changeModels("dev", [{cli:"claude",model:"other",effort:"high"}]);
    h.engine.send("second");
    await h.engine.settled();
    expect(h.calls[2]).toMatchObject({sessionId:"s1", choice:{model:"other",effort:"high"}});
    expect(h.roles()).toEqual(["dev","dev","dev"]);
  });

  it("moves only a role summary across AI providers", async () => {
    const h = harness((spec,n) => ({reply:["hello","ready","compact context","ready","ok"][n-1], sessionId:"s"+n}));
    h.engine.send("@dev hello");
    await h.engine.settled();
    await h.engine.changeModels("dev", [{cli:"codex",model:"other",effort:"high"}]);
    expect(h.calls[2].sessionId).toBe("s1");
    expect(h.calls[3].prompt).toContain("compact context");
    expect(h.calls[3].sessionId).toBeUndefined();
    h.engine.send("@dev next");
    await h.engine.settled();
    expect(h.calls[4].sessionId).toBe("s4");
  });

  it("does not switch to another saved model on limit", async () => {
    const h = harness(() => ({limit:{}}));
    h.engine.setModels("dev", [{cli:"claude",model:"a",effort:""},{cli:"codex",model:"b",effort:""}]);
    h.engine.send("@dev go");
    await h.engine.settled();
    expect(h.calls).toHaveLength(1);
    expect(h.engine.view().waiting?.kind).toBe("no-model");
  });

  it("stops after two errors on the selected model", async () => {
    const h = harness(() => ({error:"exit 1"}));
    h.engine.send("@dev go");
    await h.engine.settled();
    expect(h.calls.map(c => c.choice.cli)).toEqual(["claude","claude"]);
  });

  it("keeps the model when the reply itself says the task failed", async () => {
    const h = harness(() => say("The task failed: the tests are red."));
    h.engine.send("@dev go");
    await h.engine.settled();
    expect(h.calls).toHaveLength(1);
  });

  it("switches from a session another model left, without asking it for a summary", async () => {
    const h = harness((_spec, n) => ({ reply: n === 2 ? "ready" : "ok", sessionId: "s" + n }));
    h.engine.send("@dev hello");
    await h.engine.settled();
    h.engine.setModels("dev", [{ cli: "codex", model: "a", effort: "" }]);
    await h.engine.changeModels("dev", [{ cli: "claude", model: "b", effort: "" }]);
    expect(h.calls).toHaveLength(2);
    expect(h.engine.models("dev")[0].model).toBe("b");
  });

  it("keeps an OpenCode session to the folder it was made in", async () => {
    const h = harness((_spec, n) => ({ reply: "ok", sessionId: "s" + n }));
    h.engine.setModels("dev", [{ cli: "opencode", model: "opencode-go/a", effort: "" }]);
    h.engine.send("@dev hello");
    await h.engine.settled();
    for (let i = 0; i < 2; i++) {
      h.engine.request("dev", "build", tmpdir());
      h.engine.wake();
      await h.engine.settled();
    }
    h.engine.send("@dev again");
    await h.engine.settled();
    expect(h.calls.map((c) => c.sessionId)).toEqual([undefined, undefined, "s2", "s1"]);
  });

  it("keeps the previous model after a failed probe", async () => {
    const h = harness(() => say("bad"));
    const old = h.engine.models("dev");
    await expect(h.engine.changeModels("dev", [{cli:"codex",model:"other",effort:""}])).rejects.toThrow();
    expect(h.engine.models("dev")).toEqual(old);
  });

  it("IT-03 AC-06 names the role when no model is left, and Try again continues", async () => {
    const h = harness(() => say("planned"));
    h.signedOut.add("claude").add("codex");
    h.engine.send("@tech-lead plan it");
    await h.engine.settled();
    expect(h.engine.view().waiting).toMatchObject({ kind: "no-model", role: "tech-lead" });
    expect(h.calls).toHaveLength(0);
    h.signedOut.delete("claude");
    h.engine.tryAgain();
    await h.engine.settled();
    expect(h.calls.map((c) => c.choice.cli)).toEqual(["claude"]);
    expect(h.engine.view().waiting).toBeUndefined();
  });
});

describe("stop and restart", () => {
  it("Stop ends the run and drops the rest of that request", async () => {
    const h = harness(() => "hang");
    h.engine.send("@dev go");
    await expect.poll(() => h.engine.view().running?.role).toBe("dev");
    h.engine.stop();
    await h.engine.settled();
    expect(h.calls).toHaveLength(1);
    expect(h.engine.view()).toMatchObject({ running: undefined, queued: 0 });
  });

  it("shows interrupted after a quit, keeps queued messages and retries from the record", async () => {
    let restarted = false;
    const h = harness(() => (restarted ? say("ok") : "hang"));
    h.engine.send("@dev go");
    h.engine.send("@qa after that");
    await expect.poll(() => h.engine.view().running?.role).toBe("dev");
    h.engine.shutdown();
    await h.engine.settled();
    restarted = true;
    const again = new Engine(h.deps);
    expect(again.view().waiting).toMatchObject({ kind: "interrupted", role: "dev" });
    again.retry();
    await again.settled();
    expect(h.roles()).toEqual(["dev", "dev", "qa"]);
    expect(h.calls[1].prompt).toContain("GIT STATE");
  });
});

describe("model lists (AC-03, AC-27)", () => {
  it("AC-03 a new session has 16 roles and none named pentest", () => {
    const names = harness(() => say("")).engine.view().roles.map((r) => r.name);
    expect(names).toHaveLength(16);
    expect(names).not.toContain("pentest");
  });

  it("AC-03 keeps the owner's order after a restart and ignores bad entries", () => {
    const h = harness(() => say(""));
    const next: ModelChoice[] = [
      { cli: "codex", model: "gpt-6-sol", effort: "high" },
      { cli: "claude", model: "claude-opus-5-5", effort: "medium" },
    ];
    h.engine.setModels("dev", [...next, { cli: "claude", model: "--dangerous", effort: "" }]);
    const dev = new Engine(h.deps).view().roles.find((r) => r.name === "dev")!;
    expect(dev.models.map(({ cli, model, effort }) => ({ cli, model, effort }))).toEqual(next);
  });

  it("AC-27 marks a pay-as-you-go model", async () => {
    const h = harness(() => say("ok"));
    h.engine.setModels("dev", [{ cli: "opencode", model: "anthropic/claude-sonnet-5-5", effort: "" }]);
    h.engine.send("@dev go");
    await h.engine.settled();
    expect(h.engine.view().chat.at(-1)!.api).toBe(true);
    expect(h.engine.view().roles.find((r) => r.name === "dev")!.models[0].api).toBe(true);
  });
});

describe("review findings on PR #10", () => {
  it("gives a queued call that never started no other task's record after a restart", async () => {
    const h = harness(() => ({ updates: [{ command: "old command" }], reply: "ok", sessionId: "s" }));
    h.engine.send("@dev task one");
    await h.engine.settled();
    const queued = { id: 50, msg: 49, role: "dev", from: "you", request: "task two", level: 1 };
    writeFileSync(join(h.deps.sessionDir, "queue.yaml"), stringify({ next: 51, jobs: [queued], counts: {} }));
    const again = new Engine(h.deps);
    again.retry();
    await again.settled();
    expect(h.calls.at(-1)!.prompt).toContain("task two");
    expect(h.calls.at(-1)!.prompt).not.toContain("Unfinished work");
    expect(h.calls.at(-1)!.prompt).not.toContain("old command");
  });

  it("does not resume the session of a call that a quit cut off", async () => {
    let restarted = false;
    const h = harness(() => (restarted ? say("ok") : { updates: [{ session: "cut" }], stopped: "quit" }));
    h.engine.send("@dev go");
    await h.engine.settled();
    restarted = true;
    const again = new Engine(h.deps);
    again.retry();
    await again.settled();
    expect(h.calls[1].sessionId).toBeUndefined();
    expect(h.calls[1].prompt).toContain("Unfinished work");
  });

  it("Stop drops the request the bar shows, not one waiting for the folder", async () => {
    let free!: () => void;
    const busy = new Promise<void>((resolve) => (free = resolve));
    const h = harness(() => say("ok"));
    h.signedOut.add("claude").add("codex");
    h.engine.send("@tech-lead first");
    await h.engine.settled();
    const held = new Engine({ ...h.deps, lock: async (_dir, run) => (await busy, run()) });
    h.signedOut.clear();
    held.send("@qa second");
    held.stop();
    expect(held.view().waiting).toBeUndefined();
    free();
    await held.settled();
    expect(h.roles()).toEqual(["qa"]);
  });

  it("asks for the project folder instead of blaming the models", async () => {
    const h = harness(() => say("ok"));
    const gone = new Engine({ ...h.deps, project: { ...h.deps.project, directory: "/nowhere/at/all" } });
    gone.send("@dev go");
    await gone.settled();
    expect(h.calls).toHaveLength(0);
    expect(gone.view().waiting).toMatchObject({ kind: "problem", text: expect.stringContaining("/nowhere/at/all") });
    expect(gone.view().roles.find((r) => r.name === "dev")!.models.every((m) => !m.until)).toBe(true);
  });

  it("ignores a saved session id or queued call that is not well formed", async () => {
    const h = harness(() => say("ok"));
    const file = join(h.deps.sessionDir, "config.yaml");
    writeFileSync(file, stringify({ sessions: { dev: { key: "claude:claude-sonnet-5-5", id: "--config=x", seen: 0 } } }));
    const bad = { id: 1, msg: 1, role: "../x", from: "you", request: "r", level: 1 };
    const jobs = [bad, { ...bad, id: 2, msg: 2, role: "dev", from: "nobody" }];
    writeFileSync(join(h.deps.sessionDir, "queue.yaml"), stringify({ next: 3, jobs, counts: {} }));
    const again = new Engine(h.deps);
    expect(again.view()).toMatchObject({ waiting: undefined, queued: 0 });
    again.send("@dev go");
    await again.settled();
    expect(h.calls[0].sessionId).toBeUndefined();
  });

  it("never runs a devops call after a restart without its own Retry", async () => {
    const h = harness(() => say("ok"));
    const jobs = [
      { id: 1, msg: 1, role: "dev", from: "you", request: "r", level: 1 },
      { id: 2, msg: 2, role: "devops", from: "you", request: "deploy", level: 1 },
    ];
    writeFileSync(join(h.deps.sessionDir, "queue.yaml"), stringify({ next: 3, jobs, counts: {} }));
    const again = new Engine(h.deps);
    again.retry();
    await again.settled();
    expect(h.roles()).toEqual(["dev"]);
    expect(again.view().waiting).toMatchObject({ role: "devops" });
  });

  it("sends a resumed role what you wrote while it was running", async () => {
    let first = true;
    let engine!: Engine;
    const h = harness(() => {
      if (first) {
        first = false;
        engine.send("@qa also check the login page");
      }
      return say("my own reply");
    });
    engine = h.engine;
    engine.send("@dev go");
    await engine.settled();
    engine.send("@dev more");
    await engine.settled();
    const resumed = h.calls.at(-1)!;
    expect(resumed.sessionId).toBe("s");
    expect(resumed.prompt).toContain("also check the login page");
    expect(resumed.prompt).not.toContain("[dev] my own reply");
  });

  it("keeps no run count or waiting reason that the app did not write", async () => {
    const h = harness(() => say("ok"));
    const jobs = [
      { id: 1, msg: 1, role: "devops", from: "you", request: "deploy", level: 1, blocked: "limit" },
      { id: 2, msg: 2, role: "dev", from: "you", request: "r", level: 1, blocked: "whatever" },
    ];
    const file = join(h.deps.sessionDir, "queue.yaml");
    writeFileSync(file, stringify({ next: 3, jobs, counts: { 1: -1000, 2: 3, 9: 4 } }));
    const again = new Engine(h.deps);
    expect(again.view().waiting).toMatchObject({ kind: "interrupted", role: "devops" });
    const saved = parse(readFileSync(file, "utf8"));
    expect(saved.counts).toEqual({ 2: 3 });
    expect(saved.jobs[1].blocked).toBe("interrupted");
  });
});

describe("agent-to-agent logs", () => {
  const log = (h: ReturnType<typeof harness>, name: string) => parse(readFileSync(join(h.deps.sessionDir, `${name}.yaml`), "utf8"));

  it("logs the answer a role gives after its own @, not the request it made on the way", async () => {
    const replies = ["@dev: build it", "@junior-dev: part one", "part one done", "dev finished", "pm done"];
    const h = harness((_spec, nth) => say(replies[nth - 1]));
    h.engine.send("go");
    await h.engine.settled();
    expect(log(h, "pm-to-dev")).toMatchObject([{ request: "build it", answer: "dev finished" }]);
    expect(log(h, "pm-to-dev")).toHaveLength(1);
    expect(log(h, "dev-to-junior-dev")).toMatchObject([{ request: "part one", answer: "part one done" }]);
  });

  it("takes no log name from a saved queue that is not a role", async () => {
    const h = harness(() => say("ok"));
    const asked = { from: "../../outside", request: "r" };
    const jobs = [{ id: 1, msg: 1, role: "dev", from: "junior-dev", request: "r", level: 2, report: true, asked }];
    writeFileSync(join(h.deps.sessionDir, "queue.yaml"), stringify({ next: 2, jobs, counts: {} }));
    const again = new Engine(h.deps);
    again.retry();
    await again.settled();
    expect(parse(readFileSync(join(h.deps.sessionDir, "queue.yaml"), "utf8")).jobs).toEqual([]);
    expect(again.view().waiting).toBeUndefined();
  });
});

describe("review of 77565c2", () => {
  it("keeps two logs of the same words apart", async () => {
    let held = true;
    const h = harness((spec, nth) => {
      if (spec.role === "pm") return say(spec.prompt.includes("have answered") ? "done" : "@dev: build it");
      if (spec.role === "junior-dev") return held ? { limit: {} } : say("part done");
      if (spec.prompt.includes("have answered")) return say("dev FINAL of the first");
      return say(held && nth === 2 ? "@junior-dev: part" : "dev answers the second");
    });
    h.engine.send("first");
    await h.engine.settled();
    h.engine.send("second");
    await h.engine.settled();
    held = false;
    h.engine.tryAgain();
    await h.engine.settled();
    const log = parse(readFileSync(join(h.deps.sessionDir, "pm-to-dev.yaml"), "utf8"));
    expect(log.map((e: any) => e.answer)).toEqual(["dev FINAL of the first", "dev answers the second"]);
  });

  it("gives a new session the role's own last task and answer (plan §5)", async () => {
    const h = harness(() => ({ reply: "the widget is blue" }));
    h.engine.send("@dev what colour?");
    await h.engine.settled();
    h.engine.send("@dev and now?");
    await h.engine.settled();
    expect(h.calls[1].prompt).toContain("## Your own record");
    expect(h.calls[1].prompt).toContain("Your answer: the widget is blue");
  });
});

describe("chat members and discussion (Issue #7)", () => {
  const members = (h: ReturnType<typeof harness>) => h.engine.view().roles.filter((r) => r.member).map((r) => r.name);

  it("AC-01 adds the leads you or pm bring in, and keeps them after a restart", async () => {
    const h = harness((spec) => say(spec.role === "pm" && spec.prompt.endsWith("plan it") ? "@qa-lead: check" : "ok"));
    expect(members(h)).toEqual(["pm"]);
    h.engine.send("@tech-lead hi");
    h.engine.send("@dev hi");
    h.engine.send("plan it");
    await h.engine.settled();
    expect(members(h)).toEqual(["pm", "tech-lead", "qa-lead"]);
    expect(members({ ...h, engine: new Engine(h.deps) })).toEqual(["pm", "tech-lead", "qa-lead"]);
  });

  it("AC-01 drops names that cannot be members from a hand-edited file", () => {
    const h = harness(() => say("ok"));
    const file = join(h.deps.sessionDir, "config.yaml");
    writeFileSync(file, stringify({ members: ["dev", "root", "po"] }));
    expect(members({ ...h, engine: new Engine(h.deps) })).toEqual(["pm", "po"]);
  });

  it("AC-02 asks each member once, then pm, and runs nothing a view asks for", async () => {
    const h = harness((spec) => say(spec.role === "pm" ? "Your call.\n\n@dev: build it" : "My view.\n\n@dev: x"));
    h.engine.send("@qa-lead hi");
    h.engine.send("@tech-lead hi");
    await h.engine.settled();
    h.calls.length = 0;
    h.engine.discuss("which database?");
    await h.engine.settled();
    expect(h.roles()).toEqual(["tech-lead", "qa-lead", "pm"]);
    expect(h.calls[0].prompt).toContain("Give your view on this from your own domain, once: which database?");
    expect(h.calls[2].prompt).toContain("ask the owner to decide: which database?");
  });

  it("AC-03 runs nothing with only pm, or with no topic, and says why", async () => {
    const h = harness(() => say("ok"));
    h.engine.discuss("x");
    h.engine.discuss("  ");
    await h.engine.settled();
    expect(h.calls).toHaveLength(0);
    expect(h.notices()).toEqual([expect.stringContaining("Only pm is in this chat"), expect.stringContaining("Say what to discuss")]);
  });
});

describe("interrupt and juniors (Issue #7)", () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

  it("AC-04 stops the run and starts your waiting message with the unfinished record", async () => {
    const h = harness((spec, nth) => (nth === 1 ? "hang" : say("did B")));
    h.deps.run = ((run) => (spec, onUpdate) => {
      const handle = run(spec, onUpdate);
      if (h.calls.length === 1) onUpdate({ file: "a.ts" });
      return handle;
    })(h.deps.run);
    h.engine.send("@dev do A");
    await tick();
    expect(h.engine.view().interrupt).toBeUndefined();
    h.engine.send("@dev stop, do B");
    expect(h.engine.view().interrupt).toEqual({ role: "dev", waiting: 1 });
    h.engine.interrupt();
    await h.engine.settled();
    expect(h.calls).toHaveLength(2);
    const next = h.calls[1];
    expect(next.sessionId).toBeUndefined();
    expect(next.prompt).toContain("You were interrupted");
    expect(next.prompt).toContain("The earlier task: @dev do A");
    expect(next.prompt).toContain("- a.ts");
    expect(parse(readFileSync(join(h.deps.sessionDir, "queue.yaml"), "utf8")).jobs).toEqual([]);
  });

  it("holds the parent while a helper talks to the user", async () => {
    const h = harness((_spec,n) => ({ reply: ["@po: check it", "Which?\nResult: waiting for user", "done", "complete"][n-1], sessionId: "s" + n }));
    h.engine.send("plan");
    await h.engine.settled();
    expect(h.roles()).toEqual(["pm","po"]);
    h.engine.send("the first");
    await h.engine.settled();
    expect(h.roles()).toEqual(["pm","po","po","pm"]);
    expect(h.calls[2].sessionId).toBe("s2");
  });

  it("sends a message naming another role to it, not as the answer to a helper's question", async () => {
    const h = harness((_spec, n) => ({ reply: ["@po: check it", "Which?\nResult: waiting for user", "noted", "done", "complete"][n - 1], sessionId: "s" + n }));
    h.engine.send("plan");
    await h.engine.settled();
    h.engine.send("@dev what is the date?");
    await h.engine.settled();
    expect(h.roles()).toEqual(["pm", "po", "dev"]);
    expect(h.engine.view().direct).toBe("po");
    expect(() => h.engine.endTalk()).not.toThrow();
    h.engine.send("the first");
    await h.engine.settled();
    expect(h.roles()).toEqual(["pm", "po", "dev", "po", "pm"]);
  });

  it("brings a role asking a question into direct talk", async () => {
    const h = harness((_spec,n) => ({reply:n === 1 ? "Which field?\nResult: waiting for user" : "done",sessionId:"same"}));
    h.engine.send("@po plan");
    await h.engine.settled();
    expect(h.engine.view().direct).toBe("po");
    h.engine.send("name");
    await h.engine.settled();
    expect(h.calls[1]).toMatchObject({role:"po",sessionId:"same"});
  });

  it("AC-05 offers no interrupt for another role's message or during a discussion", async () => {
    const h = harness(() => "hang");
    h.engine.send("@dev do A");
    h.engine.send("@qa check");
    await tick();
    expect(h.engine.view().interrupt).toBeUndefined();
    h.engine.interrupt();
    expect(h.calls).toHaveLength(1);
    const d = harness(() => "hang");
    d.engine.send("@po hi");
    d.engine.stop();
    await tick();
    d.engine.discuss("x");
    await tick();
    d.engine.send("@po now");
    expect(d.engine.view().interrupt).toBeUndefined();
  });

  /** A saved queue whose first call runs and hangs, with others waiting behind it. */
  async function running(...waiting: object[]) {
    const h = harness(() => "hang");
    const job = { id: 1, msg: 1, role: "dev", from: "you", request: "A", level: 1 };
    const jobs = [job, ...waiting.map((w, i) => ({ ...job, id: i + 2, msg: 2, request: "B", ...w }))];
    writeFileSync(join(h.deps.sessionDir, "queue.yaml"), stringify({ next: 20, jobs, counts: {} }));
    const engine = new Engine(h.deps);
    engine.retry();
    await tick();
    expect(h.calls).toHaveLength(1);
    return engine;
  }

  it("AC-05 offers no interrupt for a job of the same chain, a report, a command or a held chain", async () => {
    expect((await running({})).view().interrupt).toEqual({ role: "dev", waiting: 1 });
    const cases = [
      [{ msg: 1 }],
      [{ report: true }],
      [{ command: true, from: "command" }],
      [{ role: "qa", blocked: "problem" }, {}],
    ];
    for (const waiting of cases) {
      const engine = await running(...waiting);
      expect(engine.view().interrupt).toBeUndefined();
      engine.interrupt();
      expect(engine.view().running?.role).toBe("dev");
    }
  });

  it("AC-05 offers no interrupt while a command's own call runs", async () => {
    const h = harness(() => "hang");
    h.engine.request("dev", "from a command");
    h.engine.wake();
    await tick();
    h.engine.send("@dev and this");
    expect(h.engine.view().running?.role).toBe("dev");
    expect(h.engine.view().interrupt).toBeUndefined();
  });

  it("AC-06 runs the junior a senior asks, then the senior again with the answer", async () => {
    const h = harness((spec, nth) => say(nth === 1 ? "@junior-dev: write the helper" : nth === 2 ? "helper written" : "done"));
    h.engine.send("@dev build it");
    await h.engine.settled();
    expect(h.roles()).toEqual(["dev", "junior-dev", "dev"]);
    expect(h.calls[2].prompt).toContain("helper written");
  });
});
