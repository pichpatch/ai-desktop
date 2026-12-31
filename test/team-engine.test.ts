// The role engine with a fake CLI runner. No real model, CLI or GitHub is used.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { contextWindow, modelList } from "../src/main/team/roles";
import { parse, stringify } from "yaml";
import type { RunSpec, Update } from "../src/main/team/adapters";
import { createLock, Availability, Engine, type Deps } from "../src/main/team/engine";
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
  it("AC-01 sends a message with no @ to design, the first tier, and labels the reply with role and model", async () => {
    const h = harness(() => say("hello"));
    h.engine.send("what is next?");
    await h.engine.settled();
    expect(h.roles()).toEqual(["design"]);
    const reply = h.engine.view().chat.at(-1)!;
    expect(reply).toMatchObject({ from: "design", text: "hello", model: "codex · gpt-6.3-astra" });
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
    const h = harness((spec, nth) => say(nth === 1 ? "On it.\n\n@qa: add a button" : nth === 2 ? "button added" : "all done"));
    h.engine.send("@dev add a button");
    await h.engine.settled();
    expect(h.roles()).toEqual(["dev", "qa", "dev"]);
    expect(h.calls[2].prompt).toContain("button added");
    const log = parse(readFileSync(join(h.deps.sessionDir, "dev-to-qa.yaml"), "utf8"));
    expect(log).toEqual([expect.objectContaining({ request: "add a button", answer: "button added" })]);
  });

  it("AC-02 refuses a role that does not exist, and a role asking itself", async () => {
    const h = harness((spec) => say(spec.role === "dev" ? "@devops: deploy" : "@qa: help"));
    h.engine.send("@dev ship it");
    h.engine.send("@qa check");
    await h.engine.settled();
    expect(h.roles()).toEqual(["dev", "qa"]);
    expect(h.notices()).toEqual([expect.stringContaining("no role named devops"), expect.stringContaining("qa may not ask qa")]);
  });

  it("asks for a short reply with one question on your messages, not on a role's request", async () => {
    const h = harness((spec) => say(spec.role === "dev" ? "@qa: check" : "ok"));
    h.engine.send("@dev ship it");
    await h.engine.settled();
    expect(h.calls[0].prompt).toContain("Ask at most one question");
    expect(h.calls.find((c) => c.role === "qa")!.prompt).not.toContain("How to answer the owner");
  });

  it("stops a role that keeps asking again, without waiting for you", async () => {
    const h = harness((spec) => say(spec.role === "dev" ? "@qa: again" : "done again"));
    h.engine.send("@dev loop");
    await h.engine.settled();
    expect(h.calls).toHaveLength(11);
    expect(h.engine.view().waiting).toBeUndefined();
    expect(h.notices().join("\n")).toContain("asked again 5 times");
  });

  it("stops a message at 50 runs across roles, without waiting for you", async () => {
    // Everyone asks two others, which fans out far past what one call's own limits stop.
    const others: Record<string, string> = { dev: "@qa: a\n@design: b", qa: "@design: c\n@dev: d", design: "@qa: e\n@dev: f" };
    const h = harness((spec) => say(others[spec.role] ?? "ok"));
    h.engine.send("fan out");
    await h.engine.settled();
    expect(h.calls).toHaveLength(50);
    expect(h.engine.view().waiting).toBeUndefined();
    expect(h.notices().join("\n")).toContain("reached 50 runs");
  });

  it("AC-02 never goes past 3 levels", async () => {
    const h = harness((spec) => say(spec.role === "dev" ? "@qa: a" : spec.role === "qa" ? "@design: b" : "@qa: c"));
    h.engine.send("deep");
    await h.engine.settled();
    expect(h.notices().join("\n")).toContain("3 levels");
  });

  it("lets a new message run while another one is waiting for you", async () => {
    const h = harness((spec) => (spec.role === "qa" ? { limit: {} } : say(spec.role === "dev" ? "@qa: again" : "ok")));
    h.engine.send("@dev loop");
    await h.engine.settled();
    h.engine.send("@design look");
    await h.engine.settled();
    expect(h.roles().at(-1)).toBe("design");
    expect(h.engine.view().waiting?.kind).toBe("no-model");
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

  it("keeps each role's private chat private, with its own saved session", async () => {
    const h = harness((spec) => ({ reply: "fine", sessionId: `session-${spec.role}` }));
    expect(h.engine.send("the conversation so far", undefined, "dev")).toBe("dev");
    await h.engine.settled();
    expect(h.engine.send("@qa review it", undefined, "dev")).toBe("qa");
    await h.engine.settled();
    h.engine.send("@qa review again", undefined, "qa");
    await h.engine.settled();
    expect(h.roles()).toEqual(["dev", "qa", "qa"]);
    expect(h.calls[1].prompt).not.toContain("the conversation so far");
    expect(h.calls[2].sessionId).toBe("session-qa");
  });
});

describe("user-selected models", () => {
  it("keeps the role session for same AI model changes and direct turns", async () => {
    const h = harness((spec,n) => ({reply: n === 2 ? "ready" : "ok", sessionId:"s1"}));
    h.engine.send("first", undefined, "dev");
    await h.engine.settled();
    await h.engine.changeModels("dev", [{cli:"claude",model:"other",effort:"high"}]);
    h.engine.send("second", undefined, "dev");
    await h.engine.settled();
    expect(h.calls[2]).toMatchObject({sessionId:"s1", choice:{model:"other",effort:"high"}});
    expect(h.roles()).toEqual(["dev","dev","dev"]);
  });

  it("moves a role to another AI through its context files, skill first", async () => {
    const h = harness((spec,n) => {
      // The old session is asked to save: it writes its file in the project.
      if (n === 3) {
        mkdirSync(join(spec.cwd, ".AI", "dev"), { recursive: true });
        writeFileSync(join(spec.cwd, ".AI", "dev", "memory.md"), "compact context");
      }
      return {reply:["hello","ready","saved","ready","ok"][n-1], sessionId:"s"+n};
    });
    h.engine.send("@dev hello");
    await h.engine.settled();
    await h.engine.changeModels("dev", [{cli:"codex",model:"other",effort:"high"}]);
    expect(h.calls[2].sessionId).toBe("s1");
    expect(h.calls[2].prompt).toContain(join(".AI", "dev"));
    const seed = h.calls[3].prompt;
    expect(seed.indexOf("compact context")).toBeGreaterThan(seed.indexOf("ROLE FILE OF dev"));
    expect(seed).not.toContain("@dev hello");
    expect(h.calls[3].sessionId).toBeUndefined();
    h.engine.send("@dev next");
    await h.engine.settled();
    expect(h.calls[4].sessionId).toBe("s4");
  });

  it("keeps the model when the old session saved no context file", async () => {
    const h = harness((_spec,n) => ({reply:["hello","ready","saved"][n-1], sessionId:"s"+n}));
    h.engine.send("@dev hello");
    await h.engine.settled();
    const old = h.engine.models("dev");
    await expect(h.engine.changeModels("dev", [{cli:"codex",model:"other",effort:"high"}])).rejects.toThrow("saved no context");
    expect(h.engine.models("dev")).toEqual(old);
    expect(h.calls).toHaveLength(3);
  });

  it("moves to the first fallback when the primary reaches its limit, and stays off the primary until it is back", async () => {
    const h = harness((spec) => (spec.choice.model === "a" ? {limit:{}} : say("done")));
    h.engine.setModels("dev", [{cli:"claude",model:"a",effort:""},{cli:"codex",model:"b",effort:""}]);
    h.engine.send("@dev go");
    await h.engine.settled();
    expect(h.calls.map(c => c.choice.model)).toEqual(["a","b"]);
    expect(h.engine.view().waiting).toBeUndefined();
    expect(h.engine.view().roles.find(r => r.name === "dev")!.using).toBe(1);
    h.engine.send("@dev again");
    await h.engine.settled();
    expect(h.calls.map(c => c.choice.model)).toEqual(["a","b","b"]);
    // Back to the primary once it is available again.
    h.engine.tryAgain("dev");
    expect(h.engine.view().roles.find(r => r.name === "dev")!.using).toBe(0);
  });

  it("moves on at the first error, through every fallback in order, and waits for you when none is left", async () => {
    const h = harness((spec) => (spec.choice.model === "d" ? {limit:{}} : {error:"exit 1"}));
    const list = ["a","b","c","d"].map(model => ({cli:"claude" as const,model,effort:""}));
    h.engine.setModels("dev", list);
    h.engine.send("@dev go");
    await h.engine.settled();
    expect(h.calls.map(c => c.choice.model)).toEqual(["a","b","c","d"]);
    expect(h.engine.view().waiting?.kind).toBe("no-model");
    expect(h.engine.view().roles.find(r => r.name === "dev")!.state).toBe("blocked");
  });

  it("skips a fallback whose CLI is not ready", async () => {
    const h = harness(() => say("done"));
    h.signedOut.add("claude");
    h.engine.setModels("dev", [{cli:"claude",model:"a",effort:""},{cli:"codex",model:"b",effort:""}]);
    h.engine.send("@dev go");
    await h.engine.settled();
    expect(h.calls.map(c => c.choice.model)).toEqual(["b"]);
  });

  it("keeps a primary and at most three fallbacks, each once, from the six sources only", () => {
    const h = harness(() => say("done"));
    const five = ["a","b","c","d","e"].map(model => ({cli:"claude",model,effort:""}));
    expect(() => h.engine.setModels("dev", five)).toThrow("at most 3 fallbacks");
    h.engine.setModels("dev", [five[0], five[0], {cli:"agy",model:"gemini-4-hydrogen-low",effort:"medium"}, {cli:"opencode",model:"google/gemini-4",effort:""}, {cli:"gemini",model:"g",effort:""},
      {cli:"opencode",model:"opencode-go/hy4-flash",effort:""}, {cli:"opencode",model:"openai/gpt-6.2-sol",effort:""}]);
    expect(h.engine.models("dev").map(m => m.model)).toEqual(["a","gemini-4-hydrogen","opencode-go/hy4-flash","openai/gpt-6.2-sol"]);
    expect(modelList([{cli:"opencode",model:"anthropic/claude-haiku-5-5",effort:""}])).toHaveLength(1);
    expect(contextWindow({cli:"opencode",model:"openai/gpt-6.2-sol",effort:""})).toBe(272_000);
    // agy refuses a name that ends in one effort with another `--effort`: the one in the name counts.
    expect(h.engine.models("dev")[1].effort).toBe("low");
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
    h.engine.send("@dev plan it");
    await h.engine.settled();
    expect(h.engine.view().waiting).toMatchObject({ kind: "no-model", role: "dev" });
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
    await expect.poll(() => h.engine.view().running[0]?.role).toBe("dev");
    h.engine.stop();
    await h.engine.settled();
    expect(h.calls).toHaveLength(1);
    expect(h.engine.view()).toMatchObject({ running: [], queued: 0 });
  });

  it("shows interrupted after a quit, keeps queued messages and retries from the record", async () => {
    let restarted = false;
    const h = harness(() => (restarted ? say("ok") : "hang"));
    h.engine.send("@dev go");
    h.engine.send("@qa after that");
    await expect.poll(() => h.engine.view().running[0]?.role).toBe("dev");
    h.engine.shutdown();
    await h.engine.settled();
    restarted = true;
    const again = new Engine(h.deps);
    expect(again.view().waiting).toMatchObject({ kind: "interrupted", role: "dev" });
    again.retry();
    await again.settled();
    // Both were at work, so both wait; one Retry each.
    expect(h.roles()).toEqual(["dev", "qa", "dev"]);
    expect(again.view().waiting).toMatchObject({ kind: "interrupted", role: "qa" });
    again.retry();
    await again.settled();
    expect(h.roles()).toEqual(["dev", "qa", "dev", "qa"]);
    expect(h.calls[2].prompt).toContain("GIT STATE");
  });
});

describe("model lists (AC-03, AC-27)", () => {
  it("AC-03 a new session has the four roles and none named pentest", () => {
    const names = harness(() => say("")).engine.view().roles.map((r) => r.name);
    expect(names).toEqual(["dev", "design", "qa", "cybersecurity"]);
  });

  it("AC-03 keeps the owner's order after a restart and ignores bad entries", () => {
    const h = harness(() => say(""));
    const next: ModelChoice[] = [
      { cli: "codex", model: "gpt-6-sol", effort: "high" },
      { cli: "claude", model: "claude-opus-5-6", effort: "medium" },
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
    h.engine.send("@cybersecurity first");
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

  it("drops a saved call for a role that no longer exists", async () => {
    const h = harness(() => say("ok"));
    const jobs = [
      { id: 1, msg: 1, role: "dev", from: "you", request: "r", level: 1 },
      { id: 2, msg: 2, role: "devops", from: "you", request: "deploy", level: 1 },
      { id: 3, msg: 3, role: "qa", from: "pm", request: "check", level: 2 },
    ];
    writeFileSync(join(h.deps.sessionDir, "queue.yaml"), stringify({ next: 4, jobs, counts: {} }));
    const again = new Engine(h.deps);
    again.retry();
    await again.settled();
    expect(h.roles()).toEqual(["dev"]);
    expect(again.view()).toMatchObject({ waiting: undefined, queued: 0 });
  });

  it("does not send a resumed role what you told another one", async () => {
    let first = true;
    let engine!: Engine;
    const h = harness(() => {
      if (first) {
        first = false;
        engine.send("also check the login page", undefined, "qa");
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
    expect(resumed.prompt).not.toContain("also check the login page");
    expect(resumed.prompt).not.toContain("[dev] my own reply");
  });

  it("keeps no waiting reason that the app did not write", async () => {
    const h = harness(() => say("ok"));
    const jobs = [
      { id: 1, msg: 1, role: "design", from: "you", request: "draw", level: 1, blocked: "no-model" },
      { id: 2, msg: 2, role: "dev", from: "you", request: "r", level: 1, blocked: "whatever" },
    ];
    const file = join(h.deps.sessionDir, "queue.yaml");
    writeFileSync(file, stringify({ next: 3, jobs }));
    const again = new Engine(h.deps);
    expect(again.view().waiting).toMatchObject({ kind: "no-model", role: "design" });
    const saved = parse(readFileSync(file, "utf8"));
    expect(saved.jobs[1].blocked).toBe("interrupted");
  });
});

describe("agent-to-agent logs", () => {
  const log = (h: ReturnType<typeof harness>, name: string) => parse(readFileSync(join(h.deps.sessionDir, `${name}.yaml`), "utf8"));

  it("logs the answer a role gives after its own @, not the request it made on the way", async () => {
    const replies = ["@qa: build it", "@design: part one", "part one done", "qa finished", "dev done"];
    const h = harness((_spec, nth) => say(replies[nth - 1]));
    h.engine.send("@dev go");
    await h.engine.settled();
    expect(log(h, "dev-to-qa")).toMatchObject([{ request: "build it", answer: "qa finished" }]);
    expect(log(h, "dev-to-qa")).toHaveLength(1);
    expect(log(h, "qa-to-design")).toMatchObject([{ request: "part one", answer: "part one done" }]);
  });

  it("takes no log name from a saved queue that is not a role", async () => {
    const h = harness(() => say("ok"));
    const asked = { from: "../../outside", request: "r" };
    const jobs = [{ id: 1, msg: 1, role: "dev", from: "qa", request: "r", level: 2, report: true, asked }];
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
      if (spec.role === "dev") return say(spec.prompt.includes("have answered") ? "done" : "@qa: build it");
      if (spec.role === "design") return held ? { limit: {} } : say("part done");
      if (spec.prompt.includes("have answered")) return say("qa FINAL of the first");
      return say(held && nth === 2 ? "@design: part" : "qa answers the second");
    });
    h.engine.send("@dev first");
    await h.engine.settled();
    h.engine.send("@dev second");
    await h.engine.settled();
    held = false;
    h.engine.tryAgain();
    await h.engine.settled();
    const log = parse(readFileSync(join(h.deps.sessionDir, "dev-to-qa.yaml"), "utf8"));
    expect(log.map((e: any) => e.answer)).toEqual(["qa FINAL of the first", "qa answers the second"]);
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

  it("AC-01 adds the roles you or another role bring in, and keeps them after a restart", async () => {
    const h = harness((spec) => say(spec.role === "design" && spec.prompt.endsWith("plan it") ? "@dev: check" : "ok"));
    expect(members(h)).toEqual(["design"]);
    h.engine.send("@qa hi");
    h.engine.send("plan it");
    await h.engine.settled();
    expect(members(h)).toEqual(["dev", "design", "qa"]);
    expect(members({ ...h, engine: new Engine(h.deps) })).toEqual(["dev", "design", "qa"]);
  });

  it("AC-01 drops names that cannot be members from a hand-edited file", () => {
    const h = harness(() => say("ok"));
    const file = join(h.deps.sessionDir, "config.yaml");
    writeFileSync(file, stringify({ members: ["dev", "root", "po", "qa"] }));
    // design, the first tier, is always in the chat.
    expect(members({ ...h, engine: new Engine(h.deps) })).toEqual(["dev", "design", "qa"]);
  });

  it("AC-02 asks each member once, then design, and runs nothing a view asks for", async () => {
    const h = harness((spec) => say(spec.role === "design" ? "Your call.\n\n@qa: build it" : "My view.\n\n@design: x"));
    h.engine.send("@qa hi");
    h.engine.send("@dev hi");
    await h.engine.settled();
    h.calls.length = 0;
    h.engine.discuss("which database?");
    await h.engine.settled();
    expect(h.roles()).toEqual(["dev", "qa", "design"]);
    expect(h.calls[0].prompt).toContain("Give your view on this from your own domain, once: which database?");
    expect(h.calls[2].prompt).toContain("ask the owner to decide: which database?");
    // Many calls, each with files to write: slow on Windows.
  }, 20_000);

  it("AC-03 runs nothing with only design, or with no topic, and says why", async () => {
    const h = harness(() => say("ok"));
    h.engine.discuss("x");
    h.engine.discuss("  ");
    await h.engine.settled();
    expect(h.calls).toHaveLength(0);
    expect(h.notices()).toEqual([expect.stringContaining("Only design is in this chat"), expect.stringContaining("Say what to discuss")]);
  });
});

describe("interrupt and helpers (Issue #7)", () => {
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
    expect(h.engine.view().running.every((r) => !r.waiting)).toBe(true);
    h.engine.send("@dev stop, do B");
    expect(h.engine.view().running[0]).toMatchObject({ role: "dev", waiting: 1 });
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
    const h = harness((_spec,n) => ({ reply: ["@qa: check it", "Which?\nResult: waiting for user", "done", "complete"][n-1], sessionId: "s" + n }));
    h.engine.send("@dev plan");
    await h.engine.settled();
    expect(h.roles()).toEqual(["dev","qa"]);
    h.engine.send("the first");
    await h.engine.settled();
    expect(h.roles()).toEqual(["dev","qa","qa","dev"]);
    expect(h.calls[2].sessionId).toBe("s2");
  });

  it("sends a message naming another role to it, not as the answer to a helper's question", async () => {
    const h = harness((_spec, n) => ({ reply: ["@qa: check it", "Which?\nResult: waiting for user", "noted", "done", "complete"][n - 1], sessionId: "s" + n }));
    h.engine.send("@dev plan");
    await h.engine.settled();
    h.engine.send("@design what is the date?");
    await h.engine.settled();
    expect(h.roles()).toEqual(["dev", "qa", "design"]);
    // qa still waits, in the thread of your first message.
    expect(h.engine.view()).toMatchObject({ asking: "qa", askingThread: 0 });
    h.engine.send("the first", 0);
    await h.engine.settled();
    expect(h.roles()).toEqual(["dev", "qa", "design", "qa", "dev"]);
  });

  it("leaves a role's question in the thread it was asked in, where your reply answers it", async () => {
    const h = harness((_spec,n) => ({reply:n === 1 ? "Which field?\nResult: waiting for user" : "done",sessionId:"same"}));
    h.engine.send("@qa plan");
    await h.engine.settled();
    h.engine.send("name", 0);
    await h.engine.settled();
    expect(h.calls[1]).toMatchObject({role:"qa",sessionId:"same"});
  });

  it("AC-05 offers no interrupt for another role's message or during a discussion", async () => {
    const h = harness(() => "hang");
    h.engine.send("@dev do A");
    h.engine.send("@qa check");
    await tick();
    expect(h.engine.view().running.every((r) => !r.waiting)).toBe(true);
    h.engine.interrupt();
    // qa did not have to wait for dev.
    expect(h.calls.map((c) => c.role)).toEqual(["dev", "qa"]);
    const d = harness(() => "hang");
    d.engine.send("@design hi");
    d.engine.stop();
    await tick();
    d.engine.discuss("x");
    await tick();
    d.engine.send("@design now");
    expect(d.engine.view().running.every((r) => !r.waiting)).toBe(true);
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
    expect((await running({})).view().running[0]).toMatchObject({ role: "dev", waiting: 1 });
    const cases = [
      [{ msg: 1 }],
      [{ report: true }],
      [{ command: true, from: "command" }],
      [{ role: "qa", blocked: "problem" }, {}],
    ];
    for (const waiting of cases) {
      const engine = await running(...waiting);
      expect(engine.view().running.every((r) => !r.waiting)).toBe(true);
      engine.interrupt();
      expect(engine.view().running[0]?.role).toBe("dev");
    }
  });

  it("AC-05 offers no interrupt while a command's own call runs", async () => {
    const h = harness(() => "hang");
    h.engine.request("dev", "from a command");
    h.engine.wake();
    await tick();
    h.engine.send("@dev and this");
    expect(h.engine.view().running[0]?.role).toBe("dev");
    expect(h.engine.view().running.every((r) => !r.waiting)).toBe(true);
  });

  it("AC-06 runs the role another role asks, then the asker again with the answer", async () => {
    const h = harness((spec, nth) => say(nth === 1 ? "@design: write the helper" : nth === 2 ? "helper written" : "done"));
    h.engine.send("@dev build it");
    await h.engine.settled();
    expect(h.roles()).toEqual(["dev", "design", "dev"]);
    expect(h.calls[2].prompt).toContain("helper written");
  });
});

describe("roles side by side", () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

  it("runs different roles at once, and one role's calls in turn", async () => {
    const h = harness(() => "hang");
    h.engine.send("@dev @qa look");
    h.engine.send("@design draw");
    h.engine.send("@dev next");
    await tick();
    expect(h.calls.map((c) => c.role).sort()).toEqual(["design", "dev", "qa"]);
    expect(h.engine.view().queued).toBe(1);
    h.engine.stop("qa");
    await tick();
    expect(h.engine.view().running.map((r) => r.role).sort()).toEqual(["design", "dev"]);
    h.engine.stop();
    await tick();
    expect(h.calls.map((c) => c.role).slice(3)).toEqual(["dev"]);
    h.engine.stop();
    await h.engine.settled();
    expect(h.engine.view()).toMatchObject({ running: [], queued: 0 });
  });

  it("takes a folder for itself only when no share is named", async () => {
    const lock = createLock();
    const order: string[] = [];
    const run = (name: string, share?: string) =>
      lock("p", async () => {
        order.push(`+${name}`);
        await tick();
        order.push(`-${name}`);
      }, share);
    await Promise.all([run("a", "dev"), run("b", "qa"), run("c", "dev"), run("alone"), run("d", "qa")]);
    expect(order.slice(0, 2)).toEqual(["+a", "+b"]);
    expect(order.indexOf("+c")).toBeGreaterThan(order.indexOf("-a"));
    expect(order.slice(order.indexOf("+alone"))).toEqual(["+alone", "-alone", "+d", "-d"]);
  });
});
