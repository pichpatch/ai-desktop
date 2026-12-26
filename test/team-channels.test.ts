// The feature's and the project's chat: every role reads them, answers in a thread or reacts, and
// private chats stay private. No real model or CLI is used.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RunSpec } from "../src/main/team/adapters";
import { projectDocs, readDocument, templateProblems } from "../src/main/team/docs";
import { Availability, type Deps, Engine } from "../src/main/team/engine";
import { passes } from "../src/main/team/reactions";
import type { RunResult, StopWhy } from "../src/main/team/runner";
import { PROJECT_CHAT, Store } from "../src/main/team/store";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "aid-channels-"));
  dirs.push(dir);
  return dir;
}

/** An engine where every role reads the chat; `behave` answers each run. */
function harness(behave: (spec: RunSpec) => string | "hang") {
  const root = temp();
  const store = new Store(root);
  const project = store.createProject("Demo", "", root);
  const session = store.createSession(project);
  const calls: RunSpec[] = [];
  const hanging = new Map<string, (result: RunResult) => void>();
  const deps: Deps = {
    store,
    sessionDir: store.sessionDir(project, session),
    project: { name: "Demo", brief: "", directory: root },
    skills: { dir: join(root, "skills"), roleFile: (role) => `ROLE FILE OF ${role}` },
    everyone: true,
    ready: async () => ({ ok: true, why: "" }),
    api: () => false,
    gitState: async () => "",
    availability: new Availability(),
    lock: (_dir, run) => run(),
    changed: () => {},
    run: (spec) => {
      calls.push(spec);
      const reply = behave(spec);
      if (reply === "hang") {
        const result = new Promise<RunResult>((done) => hanging.set(spec.role, done));
        return { result, stop: (why: StopWhy) => hanging.get(spec.role)!({ stopped: why }) };
      }
      return { result: Promise.resolve({ reply, sessionId: `s-${spec.role}` }), stop: () => {} };
    },
  };
  const engine = new Engine(deps);
  const chat = () => engine.view().chat.filter((e) => e.kind === "message");
  return { engine, calls, chat, hanging, store, project };
}

/** Only dev answers; the others say it is not theirs. */
const onlyDev = (spec: RunSpec) => (spec.role === "dev" ? "Done." : "not related");

describe("the feature's chat", () => {
  it("sends a message to every role: one answers in its thread, the others leave eyes", async () => {
    const h = harness(onlyDev);
    h.engine.send("add a button");
    await h.engine.settled();
    expect(h.calls.map((c) => c.role).sort()).toEqual(["cybersecurity", "design", "dev", "qa"]);
    expect(h.chat().map((e) => e.from)).toEqual(["you", "dev"]);
    expect(h.chat()[0].reactions?.eyes.sort()).toEqual(["cybersecurity", "design", "qa"]);
    expect(h.chat()[1].thread).toBe(0);
    expect(h.calls.find((c) => c.role === "qa")!.prompt).toContain("Nobody is named");
    for (const call of h.calls) expect(call.prompt).toContain("Exactly one role owns a message that names nobody");
    // A screen problem is qa's to reproduce, any other bug is dev's, and release work is qa's.
    const rule = h.calls[0].prompt;
    expect(rule).toContain("a problem the owner saw on a screen: `qa`");
    expect(rule).toContain("any other bug, error, wrong data or slowness, or one where it is not clear where it showed: `dev`");
    expect(rule).toContain("a release check, a draft release or a full test: `qa`");
    expect(rule.indexOf("saw on a screen")).toBeLessThan(rule.indexOf("any other bug"));
  });

  it("makes a named role answer, even with words that would pass", async () => {
    const h = harness(() => "not related");
    h.engine.send("@qa test it");
    await h.engine.settled();
    expect(h.chat().map((e) => e.from)).toEqual(["you", "qa"]);
    expect(h.chat()[0].reactions?.eyes.sort()).toEqual(["cybersecurity", "design", "dev"]);
    expect(h.calls.find((c) => c.role === "qa")!.prompt).toContain("The message is for you: answer it.");
  });

  it("keeps a named role's waiting call when a bystander finishes first", async () => {
    let first = true;
    const h = harness((spec) => {
      if (spec.role !== "design") return "not related";
      const hang = first;
      first = false;
      return hang ? "hang" : "Second done.";
    });
    h.engine.send("@design first");
    await new Promise((done) => setTimeout(done, 20));
    h.engine.send("@design second");
    await new Promise((done) => setTimeout(done, 20));
    h.hanging.get("design")!({ reply: "First done.", sessionId: "d" });
    await h.engine.settled();
    expect(h.chat().filter((e) => e.from === "design").map((e) => e.text)).toEqual(["First done.", "Second done."]);
  });

  it("sends a thread reply to the roles in the thread only", async () => {
    const h = harness(onlyDev);
    h.engine.send("add a button");
    await h.engine.settled();
    h.calls.length = 0;
    h.engine.send("make it blue", 0);
    await h.engine.settled();
    expect(h.calls.map((c) => c.role)).toEqual(["dev"]);
    expect(h.chat().slice(2).map((e) => [e.from, e.thread])).toEqual([["you", 0], ["dev", 0]]);
  });

  it("keeps a private chat from the other roles", async () => {
    const h = harness(onlyDev);
    h.engine.talk("dev");
    h.engine.send("a secret plan");
    await h.engine.settled();
    expect(h.calls.map((c) => c.role)).toEqual(["dev"]);
    expect(h.chat().every((e) => e.dm === "dev")).toBe(true);
    h.engine.talk();
    h.calls.length = 0;
    h.engine.send("hello all");
    await h.engine.settled();
    expect(h.calls.find((c) => c.role === "qa")!.prompt).not.toContain("a secret plan");
  });

  it("puts your reaction on a message and takes it off", () => {
    const h = harness(() => "hang");
    h.engine.send("hi");
    h.engine.react(0, "thumbsup");
    expect(h.chat()[0].reactions).toEqual({ thumbsup: ["you"] });
    h.engine.react(0, "thumbsup");
    h.engine.react(0, "nonsense");
    expect(h.chat()[0].reactions).toEqual({});
    h.engine.shutdown();
  });

  it("knows a reply that only passes", () => {
    for (const reply of ["not related", "Not relate.", "`not relevant`", "not my task"]) expect(passes(reply)).toBe(true);
    expect(passes("Noted, leaving this to qa.", "eyes")).toBe(true);
    expect(passes("This is not related to the bug, but here is the fix.")).toBe(false);
    expect(passes("@qa: look", "eyes")).toBe(false);
  });
});

describe("the project's chat and documents", () => {
  it("has one chat per project that is not a feature and cannot be deleted", () => {
    const h = harness(onlyDev);
    expect(h.store.sessionDir(h.project, PROJECT_CHAT)).toContain("project-chat");
    expect(h.store.projects()[0].sessions).toEqual(["session-1"]);
    expect(() => h.store.deleteSession(h.project, PROJECT_CHAT)).toThrow();
  });

  it("lists markdown files with their template block, and refuses other files", () => {
    const root = temp();
    mkdirSync(join(root, "docs"));
    mkdirSync(join(root, "node_modules"));
    writeFileSync(join(root, "docs", "a.md"), "---\ntitle: Login\nsummary: How you sign in\nowner: dev\nfeature: sign-in\nverified: 7a4546f\ncode: src/auth.ts, src/login.tsx\n---\n# x\n");
    writeFileSync(join(root, "docs", "b.md"), "# Just a heading\n");
    writeFileSync(join(root, "node_modules", "c.md"), "# no\n");
    writeFileSync(join(root, "secret.txt"), "x");
    expect(projectDocs(root)).toEqual([
      { path: "docs/a.md", title: "Login", summary: "How you sign in", owner: "dev", updated: "", feature: "sign-in", verified: "7a4546f", code: ["src/auth.ts", "src/login.tsx"], templated: true },
      { path: "docs/b.md", title: "Just a heading", summary: "", owner: "", updated: "", feature: "", verified: "", code: [], templated: false },
    ]);
    // A block is text anyone can write: what could reach a shell through a role is dropped.
    writeFileSync(join(root, "docs", "c.md"), "---\ntitle: T\nsummary: S\nverified: 7a4546f; rm -rf ~\ncode: src/ok.ts, -rf, ../up.ts, /etc/passwd, a.ts; curl x, $(id).ts\n---\n# x\n");
    expect(projectDocs(root).find((d) => d.path === "docs/c.md")).toMatchObject({ verified: "", code: ["src/ok.ts"] });
    rmSync(join(root, "docs", "c.md"));
    expect(readDocument(root, "docs/b.md")).toContain("Just a heading");
    expect(() => readDocument(root, "secret.txt")).toThrow();
    expect(() => readDocument(root, "../x.md")).toThrow();
    expect(templateProblems(root, ["docs/a.md", "docs/b.md"])).toEqual(["docs/b.md has no title and summary block (the document template)"]);
  });
});
