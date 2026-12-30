// One session per role, asking by tool, forks, compaction: the engine with a fake CLI runner and the
// real socket the team tools use. No real model or CLI is used.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import type { RunSpec, Update } from "../src/main/team/adapters";
import { TeamBridge } from "../src/main/team/bridge";
import { Availability, createLock, Engine, type Deps } from "../src/main/team/engine";
import { LookBack } from "../src/main/team/look-back";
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

const claude = (model = "claude-opus-5-6"): ModelChoice[] => [{ cli: "claude", model, effort: "" }];
const codex = (): ModelChoice[] => [{ cli: "codex", model: "gpt-6-luna", effort: "" }];
const flush = async (n = 30) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 2));
};
const ok = (reply: string, sessionId: string): RunResult => ({ reply, sessionId });

describe("looking back", () => {
  it("answers in the run, as the role that asks", async () => {
    const got: { text?: string; error?: string }[] = [];
    const h = await harness(async (spec, tool) => {
      if (!spec.prompt.includes("SECOND TASK")) return ok("The launch word is heron.", "s");
      got.push(await tool("team_search", { words: "launch heron" }), await tool("team_read", { chat: "session-1", message: 2 }), await tool("team_read", { chat: "session-1", message: 99 }));
      return ok("Found.", "s");
    });
    h.deps.lookBack = new LookBack(h.deps.store, "demo");
    const engine = new Engine(h.deps);
    engine.send("@dev say it");
    await engine.settled();
    engine.send("@dev SECOND TASK");
    await engine.settled();
    expect(got[0].text).toContain("chat session-1, message 2, dev");
    expect(got[1].text).toContain("The launch word is heron.");
    expect(got[2].error).toContain("no message 99");
  });
});

describe("a discussion has no team tools (Issue #7)", () => {
  it("SEC-1.4 gives tools to an ordinary run only, and starts nothing a view asks for", async () => {
    const tried: { text?: string; error?: string }[] = [];
    const h = await harness(async (spec, tool) => {
      if (!spec.prompt.includes("Team discussion") && !spec.prompt.includes("Sum up the views")) return ok("hi", "s");
      tried.push(await tool("team_ask", { to: "dev", question: "build it?" }));
      return ok("My view.\n\n@devops: deploy\n@dev: build it", "s");
    });
    h.engine.send("@qa hi");
    await h.engine.settled();
    expect(h.calls[0].team).toBeDefined();
    h.calls.length = 0;
    h.engine.discuss("which database?");
    await h.engine.settled();
    await flush();
    expect(h.roles()).toEqual(["qa", "design"]);
    expect(h.calls.map((c) => c.team)).toEqual([undefined, undefined]);
    expect(tried).toEqual([{ error: "no tools" }, { error: "no tools" }]);
    expect(h.engine.view().topics).toEqual([]);
  });
});

describe("asking by tool", () => {
  it("opens a topic after the turn, relays it to a fork, and merges the outcome into both sessions", async () => {
    const h = await harness(async (spec, tool) => {
      if (spec.role === "dev" && spec.prompt.includes("build the button")) {
        expect((await tool("team_ask", { to: "design", question: "Which button?", refs: ["ui.md#buttons"] })).text).toContain("queued");
        return ok("Waiting for design.", "dev-1");
      }
      if (spec.role === "design" && spec.team && !spec.prompt.includes("finished")) return ok("Use Button / Primary.", "dl-fork");
      if (spec.role === "dev" && spec.prompt.includes("Topic 1")) {
        if (spec.prompt.includes("Outcome of topic")) return ok("Understood, building it.", "dev-1");
        await tool("team_done", { topic: 1 });
        return ok("Thanks.", "dev-1");
      }
      if (spec.role === "design" && spec.prompt.includes("finished")) {
        await tool("team_outcome", { topic: 1, status: "decided", decision: "Button / Primary", reason: "fits", changes: "ui.md#buttons" });
        return ok("Recorded.", "dl-fork");
      }
      if (spec.role === "design") return ok("Noted, written to the Issue.", "dl-main");
      return ok("fine", "x");
    }, { dev: claude(), "design": claude() });
    h.engine.send("@dev build the button");
    await h.engine.settled();
    await h.engine.topicsSettled();
    const view = h.engine.view();
    expect(view.topics).toEqual([expect.objectContaining({ id: 1, from: "dev", to: "design", status: "decided", exchanges: 1 })]);
    // The fork is a consultant: read-only, with its own token.
    const fork = h.calls.find((c) => c.role === "design" && c.readOnly)!;
    expect(fork.team?.token).toBeTruthy();
    expect(h.calls.at(-2)).toMatchObject({ role: "design" });
    expect(h.calls.at(-1)).toMatchObject({ role: "dev" });
    expect(h.calls.at(-1)!.prompt).toContain("decision: Button / Primary");
    // Discussion log and saved topics.
    const log = readFileSync(join(h.sessionDir, "discussion", "1-dev.md"), "utf8");
    expect(log).toContain("# Topic 1: dev to design");
    expect(log).toContain("status: decided");
    expect(log).toContain("Which button?");
    expect(parse(readFileSync(join(h.sessionDir, "topics.yaml"), "utf8"))).toHaveLength(1);
    expect(h.notices().join("\n")).toContain("dev asks design (topic 1)");
    expect(h.notices().join("\n")).toContain("Topic 1 (dev and design) decided: Button / Primary");
  });

  it("forks a Claude role's own session, and gives a Codex role a fresh one", async () => {
    for (const [cli, models] of [["claude", claude()], ["codex", codex()]] as const) {
      const h = await harness(async (spec, tool) => {
        if (spec.role === "dev" && spec.prompt.includes("ask now")) {
          await tool("team_ask", { to: "qa", question: "q" });
          return ok("waiting", "dev-1");
        }
        if (spec.role === "qa" && spec.readOnly) return ok("answer", "fork-id");
        if (spec.role === "dev") {
          await tool("team_done", { topic: 1 });
          return ok("done", "dev-1");
        }
        if (spec.role === "qa" && spec.prompt.includes("This topic is finished")) return ok("x", "fork-id");
        return ok("main", "tl-main");
      }, { dev: claude(), "qa": models });
      // The role has a main session before it is asked.
      h.engine.send("@qa hello");
      await h.engine.settled();
      h.engine.send("@dev ask now");
      await h.engine.settled();
      await h.engine.topicsSettled();
      const fork = h.calls.find((c) => c.role === "qa" && c.readOnly)!;
      if (cli === "claude") expect(fork).toMatchObject({ fork: true, sessionId: "tl-main" });
      else {
        expect(fork.sessionId).toBeUndefined();
        expect(fork.prompt).toContain("ROLE FILE OF qa");
      }
    }
  });

  it("refuses a question from a fork, a second question, a bad role and an open topic", async () => {
    const answers: string[] = [];
    const h = await harness(async (spec, tool) => {
      if (spec.role === "dev" && spec.prompt.includes("go")) {
        answers.push((await tool("team_ask", { to: "nobody", question: "q" })).error ?? "");
        answers.push((await tool("team_ask", { to: "dev", question: "q" })).error ?? "");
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
      "A role cannot ask itself",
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

/** The run that asks a role to put its memory into its context files. */
const saving = (spec: RunSpec) => spec.prompt.startsWith("Your session is about to be replaced");
/** The first run of the session that replaces a compacted one. */
const seeding = (spec: RunSpec) => spec.prompt.includes("You start again from your skill and your context files");
/** What a role does when asked to save: it writes its file in the project. */
const remember = (spec: RunSpec, text: string) => {
  const dir = join(spec.cwd, ".AI", spec.role);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "memory.md"), text);
};

describe("compaction", () => {
  const compacting: Behave = async (spec) => {
    if (saving(spec)) {
      remember(spec, "MEMORY: decision A");
      return ok("saved", spec.sessionId!);
    }
    if (seeding(spec)) return { ...ok("ok", `${spec.role}-2`), context: 100_000 };
    return { ...ok("done", spec.sessionId ?? `${spec.role}-1`), context: 150_000 };
  };

  it("the button has the role rewrite its context files, then starts a new session from skill and files", async () => {
    const h = await harness(compacting, { dev: claude() });
    h.engine.send("@dev work on the login");
    await h.engine.settled();
    expect(h.calls[0].prompt).toContain("(No files yet.");
    expect(await h.engine.compact("dev")).toBe("done");
    const [save, seed] = h.calls.slice(-2);
    expect(save.sessionId).toBe("dev-1");
    expect(save.prompt).toContain(join(h.deps.project.directory, ".AI", "dev"));
    expect(save.prompt).toContain("## Postponed");
    expect(save.prompt).toContain("Leave out your reasoning");
    expect(seed.sessionId).toBeUndefined();
    // Skill first, then the context; the chat is not sent again.
    expect(seed.prompt.indexOf("ROLE FILE OF dev")).toBeGreaterThan(-1);
    expect(seed.prompt.indexOf("MEMORY: decision A")).toBeGreaterThan(seed.prompt.indexOf("ROLE FILE OF dev"));
    expect(seed.prompt).not.toContain("work on the login");
    expect(h.role("dev").session).toMatchObject({ state: "compacted", percent: 10 });
    expect(h.role("dev").session?.deadlineAt).toBeUndefined();
    h.engine.send("@dev next");
    await h.engine.settled();
    expect(h.calls.at(-1)!.sessionId).toBe("dev-2");
    expect(h.calls.at(-1)!.prompt).not.toContain("ROLE FILE");
  });

  it("keeps the old session when the role wrote no file", async () => {
    const h = await harness(async (spec) => ok(saving(spec) ? "saved" : "done", "dev-1"), { dev: claude() });
    h.engine.send("@dev work");
    await h.engine.settled();
    expect(await h.engine.compact("dev")).toBe("failed");
    expect(h.alerts.join("\n")).toContain("it wrote no file in");
    expect(h.calls.some(seeding)).toBe(false);
    h.engine.send("@dev next");
    await h.engine.settled();
    expect(h.calls.at(-1)!.sessionId).toBe("dev-1");
  });

  it("sends your own /compact to the role's CLI session as typed, and leaves its context files alone", async () => {
    const h = await harness(async (spec) => (spec.prompt.startsWith("/compact") ? { reply: "", compacted: { pre: 450_000, post: 100_000 }, sessionId: "design-1" } : compacting(spec)), { design: claude() });
    await h.engine.typedCompact("/compact");
    expect(h.calls).toHaveLength(0);
    expect(h.engine.view().chat.at(-1)!.text).toContain("it has no session yet");
    h.engine.send("@design work");
    await h.engine.settled();
    await h.engine.typedCompact("/compact keep the API notes");
    const sent = h.calls.at(-1)!;
    expect(sent).toMatchObject({ prompt: "/compact keep the API notes", sessionId: "design-1", slash: true });
    expect(h.calls.some(saving)).toBe(false);
    expect(h.role("design").session).toMatchObject({ percent: 10 });
    h.engine.send("@design more");
    await h.engine.settled();
    expect(h.calls.at(-1)!.sessionId).toBe("design-1");
  });

  it("uses the compaction skill when there is one", async () => {
    const h = await harness(compacting, { dev: claude() });
    mkdirSync(h.deps.skills.dir, { recursive: true });
    writeFileSync(join(h.deps.skills.dir, "compact.md"), "Keep only decisions.");
    h.engine.send("@dev work");
    await h.engine.settled();
    await h.engine.compact("dev");
    expect(h.calls.find(saving)!.prompt).toContain("Keep only decisions.");
    expect(h.calls.find(saving)!.prompt).not.toContain("Leave out your reasoning");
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
    expect(seeding(h.calls.at(-1)!)).toBe(true);
    expect(h.role("dev").session?.state).toBe("compacted");
    // Yellow stops the timer.
    const count = h.calls.length;
    h.clock.advance(300 * MIN);
    await flush();
    expect(h.calls).toHaveLength(count);
  });

  it("compacts after a turn that fills 60% of the window, and alerts when it is still at 60%", async () => {
    const h = await harness(async (spec, tool, nth) => {
      if (saving(spec)) return compacting(spec, tool, nth);
      return { ...ok("done", "dev-1"), context: seeding(spec) ? 650_000 : 600_000 };
    }, { dev: claude() });
    h.engine.send("@dev work");
    await h.engine.settled();
    await flush();
    expect(seeding(h.calls.at(-1)!)).toBe(true);
    expect(h.role("dev").session).toMatchObject({ state: "compacted", percent: 65 });
    expect(h.alerts.join("\n")).toContain("still at 65%");
  });

  it("tells a compacted session what is still open, once", async () => {
    const h = await harness(async (spec, tool, nth) => {
      if (spec.role === "dev" && spec.prompt.includes("ask qa now")) {
        await tool("team_ask", { to: "qa", question: "q" });
        return { ...ok("waiting", "dev-1"), context: 150_000 };
      }
      return compacting(spec, tool, nth);
    }, { dev: claude(), qa: claude() });
    h.engine.send("@dev ask qa now");
    await h.engine.settled();
    // Five exchanges and no end, so the topic stays open.
    await h.engine.topicsSettled();
    await h.engine.compact("dev");
    h.engine.send("@dev next");
    await h.engine.settled();
    const next = h.calls.at(-1)!;
    expect(next.sessionId).toBe("dev-2");
    expect(next.prompt).not.toContain("ROLE FILE");
    expect(next.prompt).toContain("still open for you: topic 1 between dev and qa");
    h.engine.send("@dev again");
    await h.engine.settled();
    expect(h.calls.at(-1)!.prompt).not.toContain("still open for you");
  });

  it("compacts Codex the same way, and reads the new session's size from its count", async () => {
    const h = await harness(async (spec, tool, nth) => {
      if (seeding(spec)) return { ...ok("ok", "cx-2"), updates: [{ tokens: 12_000, total: true }] };
      return compacting(spec, tool, nth);
    }, { dev: codex() });
    h.engine.send("@dev work");
    await h.engine.settled();
    expect(await h.engine.compact("dev")).toBe("done");
    expect(h.calls.at(-2)).toMatchObject({ sessionId: "dev-1" });
    const seeded = h.calls.at(-1)!;
    expect(seeded.sessionId).toBeUndefined();
    expect(seeded.prompt).toContain("ROLE FILE OF dev");
    expect(seeded.prompt).toContain("MEMORY: decision A");
    h.engine.send("@dev go on");
    await h.engine.settled();
    expect(h.calls.at(-1)!.sessionId).toBe("cx-2");
  });

  it("a failed compaction turns the dot gray, alerts, and is not retried", async () => {
    const h = await harness(async (spec) => (saving(spec) ? { error: "boom" } : ok("done", "dev-1")), { dev: claude() });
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
    expect(h.calls.filter(saving)).toHaveLength(2);
    expect(h.calls.filter(seeding)).toHaveLength(2);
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

  it("keeps a compaction and a call that arrives during it in order", async () => {
    const order: string[] = [];
    const h = await harness(async (spec) => {
      if (saving(spec)) {
        await flush(5);
        order.push("memory");
        remember(spec, "MEMORY");
        return ok("saved", "cx-1");
      }
      if (seeding(spec)) {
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
        await tool("team_ask", { to: "qa", question: "which?" });
        return ok("waiting", "dev-1");
      }
      return ok("not sure", spec.role === "dev" ? "dev-1" : "tl-fork");
    }, { dev: claude(), "qa": claude() });
    h.engine.send("@dev ask");
    await h.engine.settled();
    await h.engine.topicsSettled();
    expect(h.engine.view().topics[0]).toMatchObject({ status: "needs-user", exchanges: 5 });
    expect(h.alerts.join("\n")).toContain("Please decide");
    await h.engine.decide(1, "use the queue");
    const last = h.calls.slice(-2).map((c) => `${c.role}: ${c.prompt.split("\n").find((l) => l.includes("Decision on topic"))}`);
    expect(last).toEqual(["qa: Topic 1: [user] Decision on topic 1: use the queue", "dev: Topic 1: [user] Decision on topic 1: use the queue"]);
    expect(h.engine.view().topics[0].status).toBe("decided");
    expect(readdirSync(join(h.sessionDir, "discussion"))).toEqual(["1-dev.md"]);
  });
});

describe("chat members through the team tools (Issue #7)", () => {
  it("AC-01 adds the role another role asks by team_ask", async () => {
    const h = await harness(async (spec, tool) => {
      if (spec.role === "qa" && spec.prompt.endsWith("plan it")) await tool("team_ask", { to: "dev", question: "q" });
      return ok("ok", spec.role);
    }, { qa: claude(), dev: claude() });
    expect(h.role("dev").member).toBe(false);
    h.engine.send("@qa plan it");
    await h.engine.settled();
    await h.engine.topicsSettled();
    expect(h.role("dev").member).toBe(true);
  });
});
