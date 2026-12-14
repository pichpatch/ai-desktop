// One session per role, asking by tool, forks, compaction: the engine with a fake CLI runner and the
// real socket the team tools use. No real model or CLI is used.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import type { RunSpec, Update } from "../src/main/team/adapters";
import { TeamBridge } from "../src/main/team/bridge";
import { Availability, createLock, Engine, type Deps } from "../src/main/team/engine";
import { viaSocket } from "../src/main/team/mcp-server";
import type { RunResult } from "../src/main/team/runner";
import { Store } from "../src/main/team/store";
import { FakeClock } from "./fake-clock";

const MIN = 60_000;
const dirs: string[] = [];
const bridges: TeamBridge[] = [];
afterEach(() => {
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
  bridges.splice(0).forEach((b) => b.close());
});

type Tool = (name: string, args: unknown) => Promise<{ text?: string; error?: string }>;
type Behave = (spec: RunSpec, tool: Tool, nth: number) => Promise<RunResult & { updates?: Update[] }>;

async function harness(behave: Behave, models: Record<string, ModelChoice[]> = {}) {
  const root = mkdtempSync(join(tmpdir(), "ai-desktop-sessions-"));
  dirs.push(root);
  const store = new Store(root);
  const project = store.createProject("Demo", "A demo", root);
  const session = store.createSession(project);
  const sessionDir = store.sessionDir(project, session);
  const bridge = new TeamBridge();
  bridges.push(bridge);
  await bridge.listen();
  const clock = new FakeClock();
  const calls: RunSpec[] = [];
  const alerts: string[] = [];
  const deps: Deps = {
    store,
    sessionDir,
    project: { name: "Demo", brief: "A demo", directory: root },
    skills: { dir: join(root, "skills"), roleFile: (role) => `ROLE FILE OF ${role}` },
    ready: async () => ({ ok: true, why: "" }),
    api: () => false,
    gitState: async () => "",
    availability: new Availability(() => clock.now()),
    lock: (_dir, run) => run(),
    changed: () => {},
    bridge,
    team: { command: "node", script: "mcp-server.js" },
    clock,
    alert: (t) => void alerts.push(t),
    run: (spec, onUpdate) => {
      calls.push(spec);
      const tool: Tool = (name, args) => (spec.team ? viaSocket(spec.team.socket, spec.team.token)(name, args) : Promise.resolve({ error: "no tools" }));
      const result = behave(spec, tool, calls.length).then((answer) => {
        for (const update of answer.updates ?? []) onUpdate(update);
        return answer;
      });
      return { result, stop: () => {} };
    },
  };
  const engine = new Engine(deps);
  // Roles that tests give another model list.
  for (const [role, list] of Object.entries(models)) engine.setModels(role, list);
  return {
    engine,
    deps,
    calls,
    alerts,
    clock,
    sessionDir,
    roles: () => calls.map((c) => c.role),
    notices: () => engine.view().chat.filter((e) => e.kind === "notice").map((e) => e.text),
    role: (name: string) => engine.view().roles.find((r) => r.name === name)!,
  };
}

const claude = (model = "claude-opus-5-5"): ModelChoice[] => [{ cli: "claude", model, effort: "" }];
const codex = (): ModelChoice[] => [{ cli: "codex", model: "gpt-6-luna", effort: "" }];
const flush = async (n = 30) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 2));
};
const ok = (reply: string, sessionId: string): RunResult => ({ reply, sessionId });

describe("a discussion has no team tools (Issue #7)", () => {
  it("SEC-1.4 gives tools to an ordinary run only, and starts nothing a view asks for", async () => {
    const tried: { text?: string; error?: string }[] = [];
    const h = await harness(async (spec, tool) => {
      if (!spec.prompt.includes("Team discussion") && !spec.prompt.includes("Sum up the views")) return ok("hi", "s");
      tried.push(await tool("team_ask", { to: "dev", question: "build it?" }));
      return ok("My view.\n\n@devops: deploy\n@dev: build it", "s");
    });
    h.engine.send("@po hi");
    await h.engine.settled();
    expect(h.calls[0].team).toBeDefined();
    h.calls.length = 0;
    h.engine.discuss("which database?");
    await h.engine.settled();
    await flush();
    expect(h.roles()).toEqual(["po", "pm"]);
    expect(h.calls.map((c) => c.team)).toEqual([undefined, undefined]);
    expect(tried).toEqual([{ error: "no tools" }, { error: "no tools" }]);
    expect(h.engine.view().topics).toEqual([]);
  });
});

describe("asking by tool", () => {
  it("opens a topic after the turn, relays it to a fork, and merges the outcome into both sessions", async () => {
    const h = await harness(async (spec, tool) => {
      if (spec.role === "dev" && spec.prompt.includes("build the button")) {
        expect((await tool("team_ask", { to: "design-lead", question: "Which button?", refs: ["ui.md#buttons"] })).text).toContain("queued");
        return ok("Waiting for design-lead.", "dev-1");
      }
      if (spec.role === "design-lead" && spec.team && !spec.prompt.includes("finished")) return ok("Use Button / Primary.", "dl-fork");
      if (spec.role === "dev" && spec.prompt.includes("Topic 1")) {
        if (spec.prompt.includes("Outcome of topic")) return ok("Understood, building it.", "dev-1");
        await tool("team_done", { topic: 1 });
        return ok("Thanks.", "dev-1");
      }
      if (spec.role === "design-lead" && spec.prompt.includes("finished")) {
        await tool("team_outcome", { topic: 1, status: "decided", decision: "Button / Primary", reason: "fits", changes: "ui.md#buttons" });
        return ok("Recorded.", "dl-fork");
      }
      if (spec.role === "design-lead") return ok("Noted, written to the Issue.", "dl-main");
      return ok("fine", "x");
    }, { dev: claude(), "design-lead": claude() });
    h.engine.send("@dev build the button");
    await h.engine.settled();
    await h.engine.topicsSettled();
    const view = h.engine.view();
    expect(view.topics).toEqual([expect.objectContaining({ id: 1, from: "dev", to: "design-lead", status: "decided", exchanges: 1 })]);
    // The fork is a consultant: read-only, with its own token.
    const fork = h.calls.find((c) => c.role === "design-lead" && c.readOnly)!;
    expect(fork.team?.token).toBeTruthy();
    expect(h.calls.at(-2)).toMatchObject({ role: "design-lead" });
    expect(h.calls.at(-1)).toMatchObject({ role: "dev" });
    expect(h.calls.at(-1)!.prompt).toContain("decision: Button / Primary");
    // Discussion log and saved topics.
    const log = readFileSync(join(h.sessionDir, "discussion", "1-dev.md"), "utf8");
    expect(log).toContain("# Topic 1: dev to design-lead");
    expect(log).toContain("status: decided");
    expect(log).toContain("Which button?");
    expect(parse(readFileSync(join(h.sessionDir, "topics.yaml"), "utf8"))).toHaveLength(1);
    expect(h.notices().join("\n")).toContain("dev asks design-lead (topic 1)");
    expect(h.notices().join("\n")).toContain("Topic 1 (dev and design-lead) decided: Button / Primary");
  });

  it("forks a Claude role's own session, and gives a Codex role a fresh one", async () => {
    for (const [cli, models] of [["claude", claude()], ["codex", codex()]] as const) {
      const h = await harness(async (spec, tool) => {
        if (spec.role === "dev" && spec.prompt.includes("ask now")) {
          await tool("team_ask", { to: "tech-lead", question: "q" });
          return ok("waiting", "dev-1");
        }
        if (spec.role === "tech-lead" && spec.readOnly) return ok("answer", "fork-id");
        if (spec.role === "dev") {
          await tool("team_done", { topic: 1 });
          return ok("done", "dev-1");
        }
        if (spec.role === "tech-lead" && spec.prompt.includes("finished")) return ok("x", "fork-id");
        return ok("main", "tl-main");
      }, { dev: claude(), "tech-lead": models });
      // The role has a main session before it is asked.
      h.engine.send("@tech-lead hello");
      await h.engine.settled();
      h.engine.send("@dev ask now");
      await h.engine.settled();
      await h.engine.topicsSettled();
      const fork = h.calls.find((c) => c.role === "tech-lead" && c.readOnly)!;
      if (cli === "claude") expect(fork).toMatchObject({ fork: true, sessionId: "tl-main" });
      else {
        expect(fork.sessionId).toBeUndefined();
        expect(fork.prompt).toContain("ROLE FILE OF tech-lead");
      }
    }
  });

  it("refuses a question from a fork, a second question, a bad role and an open topic", async () => {
    const answers: string[] = [];
    const h = await harness(async (spec, tool) => {
      if (spec.role === "dev" && spec.prompt.includes("go")) {
        answers.push((await tool("team_ask", { to: "nobody", question: "q" })).error ?? "");
        answers.push((await tool("team_ask", { to: "devops", question: "q" })).error ?? "");
        answers.push((await tool("team_ask", { to: "qa", question: "" })).error ?? "");
        await tool("team_ask", { to: "qa", question: "first" });
        answers.push((await tool("team_ask", { to: "qa", question: "second" })).error ?? "");
        return ok("waiting", "dev-1");
      }
      if (spec.role === "qa" && spec.readOnly && !spec.prompt.includes("This topic is finished")) {
        answers.push((await tool("team_ask", { to: "design", question: "can I?" })).error ?? "");
        answers.push((await tool("team_done", { topic: 1 })).error ?? "");
        return ok("hm", "qa-fork");
      }
      if (spec.role === "dev") {
        answers.push((await tool("team_ask", { to: "qa", question: "another" })).error ?? "");
        await tool("team_done", { topic: 1 });
        return ok("done", "dev-1");
      }
      if (spec.prompt.includes("This topic is finished")) {
        answers.push((await tool("team_outcome", { topic: 99, status: "decided", decision: "d", reason: "r" })).error ?? "");
        answers.push((await tool("team_outcome", { topic: 1, status: "maybe", decision: "d", reason: "r" })).error ?? "");
        return ok("x", "qa-fork");
      }
      return ok("ok", "m");
    }, { dev: claude(), qa: claude() });
    h.engine.send("@dev go");
    await h.engine.settled();
    await h.engine.topicsSettled();
    const all = answers.join("\n");
    for (const part of [
      "no role named nobody",
      "Only the owner calls devops",
      "Write the question",
      "one topic at a time",
      "consultant",
      "not a topic you opened",
      "still open",
      "own topic",
      "status must be",
    ]) expect(all).toContain(part);
  });

  it("does not open a topic when the asking run failed", async () => {
    const h = await harness(async (spec, tool) => {
      await tool("team_ask", { to: "qa", question: "q" });
      return { error: "boom" };
    }, { dev: claude() });
    h.engine.send("@dev x");
    await h.engine.settled();
    expect(h.engine.view().topics).toEqual([]);
  });
});

describe("compaction", () => {
  const compacting: Behave = async (spec, _tool, nth) => {
    if (spec.prompt.startsWith("/compact")) return { reply: "", sessionId: "dev-1", compacted: { pre: 90_000, post: 20_000 } };
    return { ...ok("done", "dev-1"), context: 30_000 };
  };

  it("the button sends /compact with the compaction instruction and turns the dot yellow", async () => {
    const h = await harness(compacting, { dev: claude() });
    h.engine.send("@dev work");
    await h.engine.settled();
    expect(await h.engine.compact("dev")).toBe("done");
    const run = h.calls.at(-1)!;
    expect(run.prompt).toMatch(/^\/compact Keep: every confirmed requirement/);
    expect(run).toMatchObject({ slash: true, sessionId: "dev-1" });
    expect(h.role("dev").session).toMatchObject({ state: "compacted", percent: 10 });
    expect(h.role("dev").session?.deadlineAt).toBeUndefined();
  });

  it("uses the compaction skill when there is one", async () => {
    const h = await harness(compacting, { dev: claude() });
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(h.deps.skills.dir, { recursive: true });
    writeFileSync(join(h.deps.skills.dir, "compact.md"), "Keep only decisions.");
    h.engine.send("@dev work");
    await h.engine.settled();
    await h.engine.compact("dev");
    expect(h.calls.at(-1)!.prompt).toBe("/compact Keep only decisions.");
  });

  it("compacts a session idle for 55 minutes by itself, and shows a countdown before", async () => {
    const h = await harness(compacting, { dev: claude() });
    h.engine.send("@dev work");
    await h.engine.settled();
    h.clock.advance(5 * MIN);
    const session = h.role("dev").session!;
    expect(session.state).toBe("idle");
    expect(session.deadlineAt! - h.clock.now()).toBe(50 * MIN);
    h.clock.advance(50 * MIN);
    await flush();
    expect(h.calls.at(-1)!.prompt).toMatch(/^\/compact/);
    expect(h.role("dev").session?.state).toBe("compacted");
    // Yellow stops the timer.
    const count = h.calls.length;
    h.clock.advance(300 * MIN);
    await flush();
    expect(h.calls).toHaveLength(count);
  });

  it("compacts after a turn that fills 60% of the window, and alerts when it is still at 60%", async () => {
    const h = await harness(async (spec) => {
      if (spec.prompt.startsWith("/compact")) return { reply: "", sessionId: "dev-1", compacted: { pre: 170_000, post: 130_000 } };
      return { ...ok("done", "dev-1"), context: 120_000 };
    }, { dev: claude() });
    h.engine.send("@dev work");
    await h.engine.settled();
    await flush();
    expect(h.calls.at(-1)!.prompt).toMatch(/^\/compact/);
    expect(h.role("dev").session).toMatchObject({ state: "compacted", percent: 65 });
    expect(h.alerts.join("\n")).toContain("still at 65%");
  });

  it("tells a compacted session what is still open, once", async () => {
    const h = await harness(async (spec, tool, nth) => {
      if (spec.role === "dev" && spec.prompt.includes("work")) {
        await tool("team_ask", { to: "qa", question: "q" });
        return { ...ok("waiting", "dev-1"), context: 30_000 };
      }
      return compacting(spec, tool, nth);
    }, { dev: claude(), qa: claude() });
    h.engine.send("@dev work");
    await h.engine.settled();
    // Five exchanges and no end, so the topic stays open.
    await h.engine.topicsSettled();
    await h.engine.compact("dev");
    h.engine.send("@dev next");
    await h.engine.settled();
    const next = h.calls.at(-1)!;
    expect(next.sessionId).toBe("dev-1");
    expect(next.prompt).not.toContain("ROLE FILE");
    expect(next.prompt).toContain("still open for you: topic 1 between dev and qa");
    h.engine.send("@dev again");
    await h.engine.settled();
    expect(h.calls.at(-1)!.prompt).not.toContain("still open for you");
  });

  it("Codex has no /compact in exec: the role writes its memory and a new session starts from it", async () => {
    const h = await harness(async (spec) => {
      if (spec.prompt.includes("Keep: every confirmed")) return ok("MEMORY: decision A", "cx-1");
      if (spec.prompt.includes("Your memory from before")) return { ...ok("ok", "cx-2"), updates: [{ tokens: 12_000, total: true }] };
      return ok("done", "cx-1");
    }, { dev: codex() });
    h.engine.send("@dev work");
    await h.engine.settled();
    expect(await h.engine.compact("dev")).toBe("done");
    expect(h.calls.at(-2)).toMatchObject({ sessionId: "cx-1" });
    const seeded = h.calls.at(-1)!;
    expect(seeded.sessionId).toBeUndefined();
    expect(seeded.prompt).toContain("ROLE FILE OF dev");
    expect(seeded.prompt).toContain("MEMORY: decision A");
    h.engine.send("@dev go on");
    await h.engine.settled();
    expect(h.calls.at(-1)!.sessionId).toBe("cx-2");
  });

  it("a failed compaction turns the dot gray, alerts, and is not retried", async () => {
    const h = await harness(async (spec) => (spec.prompt.startsWith("/compact") ? { error: "boom" } : ok("done", "dev-1")), { dev: claude() });
    h.engine.send("@dev work");
    await h.engine.settled();
    expect(await h.engine.compact("dev")).toBe("failed");
    expect(h.role("dev").session).toMatchObject({ state: "failed" });
    expect(h.alerts.join("\n")).toContain("boom");
  });

  it("will not compact a role that has no session", async () => {
    const h = await harness(compacting, { dev: claude() });
    expect(await h.engine.compact("dev")).toContain("skipped");
  });

  it("compact all takes the idle sessions only", async () => {
    const h = await harness(compacting, { dev: claude(), qa: claude() });
    h.engine.send("@dev a");
    h.engine.send("@qa b");
    await h.engine.settled();
    await h.engine.compactAll();
    expect(h.calls.filter((c) => c.prompt.startsWith("/compact"))).toHaveLength(2);
    expect(h.notices().join("\n")).toContain("Compact all: 2 compacted");
  });
});

describe("new session", () => {
  it("forgets the role's session, so its next call starts from the role file", async () => {
    const h = await harness(async () => ok("done", "dev-1"), { dev: claude() });
    h.engine.send("@dev a");
    await h.engine.settled();
    h.engine.send("@dev b");
    await h.engine.settled();
    expect(h.calls.at(-1)!.sessionId).toBe("dev-1");
    h.engine.newSession("dev");
    expect(h.role("dev").session).toBeUndefined();
    h.engine.send("@dev c");
    await h.engine.settled();
    expect(h.calls.at(-1)!.sessionId).toBeUndefined();
    expect(h.calls.at(-1)!.prompt).toContain("ROLE FILE OF dev");
  });

  it("says which topics are open before you confirm", async () => {
    const h = await harness(async (spec, tool) => {
      if (spec.role === "dev" && spec.prompt.includes("ask")) {
        await tool("team_ask", { to: "qa", question: "q" });
        return ok("waiting", "dev-1");
      }
      return ok("never ends", "x");
    }, { dev: claude(), qa: claude() });
    h.engine.send("@dev ask");
    await h.engine.settled();
    // Five exchanges and no end: the topic waits for you.
    await h.engine.topicsSettled();
    expect(h.role("dev").loses).toContain("topic 1 between dev and qa (needs-user)");
  });
});

describe("review fixes", () => {
  it("still gives a role the chat it has not seen after a topic turn in its session", async () => {
    const h = await harness(async (spec, tool) => {
      if (spec.role === "dev" && spec.prompt.endsWith("@dev ask now")) {
        await tool("team_ask", { to: "qa", question: "q" });
        return ok("waiting", "dev-1");
      }
      if (spec.role === "dev" && spec.prompt.includes("Topic 1")) {
        if (!spec.prompt.includes("Outcome")) await tool("team_done", { topic: 1 });
        return ok("noted", "dev-1");
      }
      if (spec.prompt.includes("This topic is finished")) {
        await tool("team_outcome", { topic: 1, status: "decided", decision: "d", reason: "r" });
      }
      return ok("answer", spec.role);
    }, { dev: claude(), qa: claude() });
    h.engine.send("@dev ask now");
    await h.engine.settled();
    await h.engine.topicsSettled();
    h.engine.send("@dev continue");
    await h.engine.settled();
    // qa's reply to the outcome was said while dev was not in a queue turn.
    expect(h.calls.at(-1)!.prompt).toContain("[qa] answer");
  });

  it("keeps a Codex compaction and a call that arrives during it in order", async () => {
    const order: string[] = [];
    const h = await harness(async (spec) => {
      if (spec.prompt.includes("Keep: every confirmed")) {
        await flush(5);
        order.push("memory");
        return ok("MEMORY", "cx-1");
      }
      if (spec.prompt.includes("Your memory from before")) {
        order.push("seed");
        return ok("ok", "cx-2");
      }
      order.push(`call ${spec.sessionId ?? "new"}`);
      return ok("done", spec.sessionId ?? "cx-1");
    }, { dev: codex() });
    h.deps.lock = createLock();
    h.engine.send("@dev work");
    await h.engine.settled();
    const compacted = h.engine.compact("dev");
    h.engine.send("@dev meanwhile");
    await compacted;
    await h.engine.settled();
    expect(order).toEqual(["call new", "memory", "seed", "call cx-2"]);
  });

  it("starts no new session while the role is working", async () => {
    let release = () => {};
    const h = await harness(() => new Promise((resolve) => (release = () => resolve(ok("done", "dev-1")))), { dev: claude() });
    h.engine.send("@dev a");
    await flush(5);
    h.engine.newSession("dev");
    expect(h.notices().join("\n")).toContain("dev is busy");
    release();
    await h.engine.settled();
  });
});

describe("a topic that does not finish", () => {
  it("alerts you after five exchanges and takes your decision to both roles", async () => {
    const h = await harness(async (spec, tool) => {
      if (spec.role === "dev" && spec.prompt.includes("ask")) {
        await tool("team_ask", { to: "tech-lead", question: "which?" });
        return ok("waiting", "dev-1");
      }
      return ok("not sure", spec.role === "dev" ? "dev-1" : "tl-fork");
    }, { dev: claude(), "tech-lead": claude() });
    h.engine.send("@dev ask");
    await h.engine.settled();
    await h.engine.topicsSettled();
    expect(h.engine.view().topics[0]).toMatchObject({ status: "needs-user", exchanges: 5 });
    expect(h.alerts.join("\n")).toContain("Please decide");
    await h.engine.decide(1, "use the queue");
    const last = h.calls.slice(-2).map((c) => `${c.role}: ${c.prompt.split("\n").find((l) => l.includes("Decision on topic"))}`);
    expect(last).toEqual(["tech-lead: Topic 1: [user] Decision on topic 1: use the queue", "dev: Topic 1: [user] Decision on topic 1: use the queue"]);
    expect(h.engine.view().topics[0].status).toBe("decided");
    expect(readdirSync(join(h.sessionDir, "discussion"))).toEqual(["1-dev.md"]);
  });
});

describe("chat members through the team tools (Issue #7)", () => {
  it("AC-01 adds the lead pm asks by team_ask", async () => {
    const h = await harness(async (spec, tool) => {
      if (spec.role === "pm" && spec.prompt.endsWith("plan it")) await tool("team_ask", { to: "design-lead", question: "q" });
      return ok("ok", spec.role);
    }, { pm: claude(), "design-lead": claude() });
    h.engine.send("plan it");
    await h.engine.settled();
    await h.engine.topicsSettled();
    expect(h.role("design-lead").member).toBe(true);
  });
});

describe("agy asks in its reply (Issue #8)", () => {
  const agy = (): ModelChoice[] => [{ cli: "agy", model: "gemini-4-hydrogen-low", effort: "" }];
  const team = (value: object) => `Team: ${JSON.stringify(value)}`;
  const closing = "This topic is finished";

  it("AC-02 opens a topic, calls it done and writes the outcome, as lines", async () => {
    const h = await harness(async (spec) => {
      if (spec.role === "design-lead" && spec.prompt.includes(closing)) {
        return ok(`Recorded.\n${team({ tool: "team_outcome", topic: 1, status: "decided", decision: "Primary", reason: "fits" })}`, "dl-2");
      }
      if (spec.role === "design-lead") return ok("Use Primary.", "dl-1");
      if (spec.prompt.includes("Outcome of topic")) return ok("Building it.", "dev-1");
      if (spec.prompt.includes("Topic 1")) return ok(`Thanks.\n${team({ tool: "team_done", topic: 1 })}`, "dev-1");
      return ok(`Waiting.\n${team({ tool: "team_ask", to: "design-lead", question: "Which button?" })}`, "dev-1");
    }, { dev: agy(), "design-lead": agy() });
    h.engine.send("@dev build the button");
    await h.engine.settled();
    await h.engine.topicsSettled();
    expect(h.engine.view().topics).toEqual([expect.objectContaining({ from: "dev", to: "design-lead", status: "decided" })]);
    expect(h.calls[0].team).toBeUndefined();
    expect(h.calls[0].prompt).toContain("You have no team_ask");
    // The consultant runs without auto-approval, and no line is left in what is shown or relayed.
    expect(h.calls.find((c) => c.role === "design-lead")!.readOnly).toBe(true);
    expect(h.engine.view().chat.some((e) => e.text.includes("Team: {"))).toBe(false);
    expect(readFileSync(join(h.sessionDir, "discussion", "1-dev.md"), "utf8")).not.toContain("Team: {");
  });

  it("AC-02 runs nothing quoted in a code block, and brings a refusal back to the role", async () => {
    const quoted = "```\n" + team({ tool: "team_ask", to: "qa", question: "q" }) + "\n```";
    const h = await harness(async (spec, _tool, nth) => {
      if (nth === 1) return ok(quoted, "dev-1");
      if (nth === 2) return ok(`Asking.\n${team({ tool: "team_ask", to: "devops", question: "deploy?" })}`, "dev-1");
      return ok("All right.", "dev-1");
    }, { dev: agy() });
    h.engine.send("@dev how do you ask?");
    await h.engine.settled();
    h.engine.send("@dev now ask devops");
    await h.engine.settled();
    expect(h.engine.view().topics).toEqual([]);
    expect(h.roles()).toEqual(["dev", "dev", "dev"]);
    expect(h.calls[2].prompt).toContain("## Your task now, from the app");
    expect(h.calls[2].prompt).toContain("team_ask: Only the owner calls devops.");
    expect(h.notices().join("\n")).toContain("dev, team_ask: Only the owner calls devops.");
  });

  it("AC-02 asks you when the consultant writes no outcome", async () => {
    const h = await harness(async (spec) => {
      if (spec.role === "design-lead") return ok("Use Primary.", "dl-1");
      if (spec.prompt.includes("Topic 1")) return ok(`Thanks.\n${team({ tool: "team_done", topic: 1 })}`, "dev-1");
      return ok(team({ tool: "team_ask", to: "design-lead", question: "Which?" }), "dev-1");
    }, { dev: agy(), "design-lead": agy() });
    h.engine.send("@dev build it");
    await h.engine.settled();
    await h.engine.topicsSettled();
    expect(h.engine.view().topics[0].status).toBe("needs-user");
  });

  it("AC-03 compacts into a new conversation seeded with its own summary", async () => {
    const h = await harness(async (spec) => {
      if (spec.prompt.startsWith("Write your memory") && spec.prompt.endsWith("Reply with the memory only.")) return ok("MEMORY OF DEV", "old");
      if (spec.prompt.includes("Your memory from before")) return ok("ok", "new");
      return ok("done", "old");
    }, { dev: agy() });
    h.engine.send("@dev do it");
    await h.engine.settled();
    expect(await h.engine.compact("dev")).toBe("done");
    expect(h.calls[1]).toMatchObject({ sessionId: "old" });
    expect(h.calls[2].sessionId).toBeUndefined();
    expect(h.calls[2].prompt).toContain("MEMORY OF DEV");
    h.engine.send("@dev next");
    await h.engine.settled();
    expect(h.calls[3].sessionId).toBe("new");
  });
});
