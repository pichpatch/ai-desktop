import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { fakeTeam, temp } from "./helpers";

const MINUTE = 60_000;

describe("@ routing", () => {
  it("AC-01 answers a plain message with pm and @role with that role, labelled with the model", async () => {
    const t = fakeTeam(() => ({ reply: "Hello." }));
    await t.team.send(t.project, t.session, "hi");
    await t.team.send(t.project, t.session, "@tech-lead how?");
    expect(t.ran()).toEqual(["pm", "tech-lead"]);
    const last = t.store.session(t.project, t.session).messages().at(-1)!;
    expect(last).toMatchObject({ from: "tech-lead", model: "claude · claude-opus-5-5", text: "Hello." });
  });

  it("runs the called role, gives its answer back, and logs both sides", async () => {
    const t = fakeTeam((r, n) => ({ reply: n === 1 ? "On it.\n@dev: build X" : n === 2 ? "Built X." : "All done." }));
    await t.team.send(t.project, t.session, "make X");
    expect(t.ran()).toEqual(["pm", "dev", "pm"]);
    expect(t.calls[2].prompt).toContain("Built X.");
    const log = parse(readFileSync(join(t.store.session(t.project, t.session).dir, "pm-to-dev.yaml"), "utf8"));
    expect(log).toMatchObject([{ request: "build X", answer: "Built X." }]);
  });

  it("IT-01 AC-02 stops an endless chain at the limit and asks", async () => {
    const t = fakeTeam((r) => ({ reply: r.role === "pm" ? "@dev: again" : "@junior-dev: again" }));
    await t.team.send(t.project, t.session, "go");
    expect(t.calls).toHaveLength(10);
    expect(t.team.view(t.project, t.session).run.status).toBe("limit");
    await t.team.answer(t.project, t.session, "continue");
    expect(t.calls).toHaveLength(20);
    await t.team.answer(t.project, t.session, "stop");
    expect(t.team.view(t.project, t.session).run.status).toBe("idle");
  });

  it("AC-02 runs nothing for an agent's @devops or for a role it may not call", async () => {
    const t = fakeTeam((r) => ({ reply: r.role === "pm" ? "@devops: deploy" : "@po: why" }));
    await t.team.send(t.project, t.session, "go");
    await t.team.send(t.project, t.session, "@dev go");
    expect(t.ran()).toEqual(["pm", "dev"]);
    expect(t.chat().join("\n")).toContain("Only you can call devops");
    await t.team.send(t.project, t.session, "@devops check");
    expect(t.ran()).toEqual(["pm", "dev", "devops"]);
  });

  it("says so for an unknown role and runs nothing", async () => {
    const t = fakeTeam(() => ({ reply: "x" }));
    await t.team.send(t.project, t.session, "@dvev go");
    expect(t.calls).toHaveLength(0);
    expect(t.chat().at(-1)).toContain("no role named dvev");
  });
});

describe("sessions", () => {
  it("resumes a role's session with only what is new", async () => {
    const t = fakeTeam(() => ({ reply: "ok" }));
    await t.team.send(t.project, t.session, "first message");
    await t.team.send(t.project, t.session, "@dev middle message");
    await t.team.send(t.project, t.session, "third message");
    expect(t.calls[0].session).toBeUndefined();
    expect(t.calls[0].prompt).toContain("# Contract");
    expect(t.calls[2].session).toBe("s1");
    expect(t.calls[2].prompt).toContain("middle message");
    expect(t.calls[2].prompt).not.toContain("first message");
    expect(t.calls[2].prompt).not.toContain("# Contract");
  });

  it("starts reviewers anew each time, without the conversation", async () => {
    const t = fakeTeam(() => ({ reply: "ok" }));
    await t.team.send(t.project, t.session, "secret plan");
    await t.team.send(t.project, t.session, "@code-reviewer look");
    await t.team.send(t.project, t.session, "@code-reviewer again");
    expect(t.calls[2].session).toBeUndefined();
    expect(t.calls[2].prompt).not.toContain("secret plan");
    expect(t.calls[2].prompt).not.toContain("look");
    expect(t.calls[2].addDir).toBeUndefined();
  });
});

describe("fallback", () => {
  it("IT-02 AC-04 AC-05 hands a cut-off task to the next model, then returns in a new session", async () => {
    const repo = temp();
    execFileSync("git", ["-C", repo, "init", "-q", "-b", "work"]);
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t.test", "commit", "-q", "--allow-empty", "-m", "i"]);
    execFileSync("touch", [join(repo, "half-done.txt")]);
    let resetsAt = 0;
    const t = fakeTeam((r) => {
      if (r.cli === "claude" && resetsAt === 0) {
        resetsAt = t.clock.now / 1000 + 3600;
        return { events: [{ kind: "command", text: "pnpm add left-pad" }], limit: { resetsAt } };
      }
      return { reply: "Finished." };
    }, repo);
    await t.team.send(t.project, t.session, "@dev build it");
    expect(t.calls.map((c) => c.cli)).toEqual(["claude", "codex"]);
    const handoff = t.calls[1].prompt;
    for (const part of ["# dev", "build it", "pnpm add left-pad", "half-done.txt", "work"]) expect(handoff).toContain(part);
    expect(t.chat().join("\n")).toContain("continues on codex · gpt-6.2-astra");

    await t.team.send(t.project, t.session, "@dev more");
    expect(t.calls[2].cli).toBe("codex");
    t.clock.now = resetsAt * 1000 + 1;
    await t.team.send(t.project, t.session, "@dev and more");
    expect(t.calls[3].cli).toBe("claude");
    expect(t.calls[3].session).toBeUndefined();
    expect(t.calls[3].prompt).toContain("# dev");
  });

  it("IT-03 AC-06 names the role when no model is available, and Try again continues", async () => {
    const t = fakeTeam(() => ({ reply: "ok" }));
    t.checks.claude = { state: "logged-out", detail: "", oauth: [] };
    t.checks.codex = { state: "not-installed", detail: "", oauth: [] };
    await t.team.send(t.project, t.session, "@tech-lead how?");
    expect(t.calls).toHaveLength(0);
    const run = t.team.view(t.project, t.session).run;
    expect(run).toMatchObject({ status: "no-model", role: "tech-lead" });
    delete t.checks.claude;
    await t.team.answer(t.project, t.session, "retry");
    expect(t.ran()).toEqual(["tech-lead"]);
    expect(t.team.view(t.project, t.session).run.status).toBe("idle");
  });

  it("marks a model away after two runs without a reply", async () => {
    const t = fakeTeam((r) => (r.cli === "claude" ? { error: "crashed" } : { reply: "ok" }));
    await t.team.send(t.project, t.session, "@dev go");
    expect(t.calls.map((c) => c.cli)).toEqual(["claude", "claude", "codex"]);
  });

  it("starts a new session when a resumed one is lost", async () => {
    const t = fakeTeam((r) => (r.session ? { error: "no such session" } : { reply: "ok" }));
    await t.team.send(t.project, t.session, "one");
    await t.team.send(t.project, t.session, "two");
    expect(t.calls.map((c) => c.session)).toEqual([undefined, "s1", undefined]);
  });

  it("AC-04 Switch model moves a running task to the next model", async () => {
    const t = fakeTeam((r) => (r.cli === "claude" ? { hang: true } : { reply: "ok" }));
    const sent = t.team.send(t.project, t.session, "@dev go");
    await expect.poll(() => t.calls.length).toBe(1);
    await t.team.switchModel(t.project, t.session);
    await sent;
    expect(t.calls.map((c) => c.cli)).toEqual(["claude", "codex"]);
    expect(t.chat().join("\n")).toContain("you switched");
  });

  it("Stop keeps the request, and Retry carries the progress over", async () => {
    let hang = true;
    const t = fakeTeam(() => (hang ? { hang: true, events: [{ kind: "file", path: "/w/half.ts" }] } : { reply: "ok" }));
    const sent = t.team.send(t.project, t.session, "@dev go");
    await expect.poll(() => t.calls.length).toBe(1);
    await expect(t.team.send(t.project, t.session, "now")).rejects.toThrow();
    await t.team.stop(t.project, t.session);
    await sent;
    expect(t.team.view(t.project, t.session).run.status).toBe("interrupted");
    hang = false;
    await t.team.answer(t.project, t.session, "retry");
    expect(t.calls[1].prompt).toContain("/w/half.ts");
  });

  it("shows a run cut off by quitting as interrupted", async () => {
    const t = fakeTeam(() => ({ hang: true }));
    void t.team.send(t.project, t.session, "@dev go");
    await expect.poll(() => t.calls.length).toBe(1);
    await t.team.stopAll();
    expect(t.team.busy()).toBe(false);
    expect(t.team.view(t.project, t.session).run.status).toBe("interrupted");
  });

  it("AC-03 uses the owner's model order", async () => {
    const t = fakeTeam(() => ({ reply: "ok" }));
    t.team.setModels(t.project, t.session, "dev", [{ cli: "opencode", model: "opencode-go/deepseek-v4.1-flash", effort: "" }]);
    await t.team.send(t.project, t.session, "@dev go");
    expect(t.calls[0].cli).toBe("opencode");
  });

  it("runs one agent at a time in a folder without git", async () => {
    const t = fakeTeam(() => ({ hang: true }));
    const other = t.store.createSession(t.project);
    void t.team.send(t.project, t.session, "go");
    await expect.poll(() => t.calls.length).toBe(1);
    await expect(t.team.send(t.project, other, "go")).rejects.toThrow(/git/);
    await t.team.stopAll();
  });
});

describe("records and history", () => {
  it("logs the final answer of a role that itself asked a junior", async () => {
    const t = fakeTeam((r, n) => ({ reply: ["@dev: build", "@junior-dev: helper", "Helper made.", "All built.", "Done."][n - 1] }));
    await t.team.send(t.project, t.session, "go");
    expect(t.ran()).toEqual(["pm", "dev", "junior-dev", "dev", "pm"]);
    const dir = t.store.session(t.project, t.session).dir;
    expect(parse(readFileSync(join(dir, "pm-to-dev.yaml"), "utf8"))).toMatchObject([{ request: "build", answer: "All built." }]);
    expect(parse(readFileSync(join(dir, "dev-to-junior-dev.yaml"), "utf8"))).toMatchObject([{ answer: "Helper made." }]);
    expect(t.calls[4].prompt).toContain("All built.");
  });

  it("sends exactly what is new, even when a message repeats", async () => {
    const t = fakeTeam((r, n) => ({ reply: `reply ${n}` }));
    await t.team.send(t.project, t.session, "again");
    await t.team.send(t.project, t.session, "@dev between");
    await t.team.send(t.project, t.session, "again");
    expect(t.calls[2].prompt).toBe("# New since your last turn\n\n[owner] @dev between\n\n[dev] reply 2\n\n# Request from owner\n\nagain");
  });

  it("gives a new session the role's own earlier replies and a repeated message", async () => {
    const t = fakeTeam((r, n) => ({ reply: `reply ${n}` }));
    await t.team.send(t.project, t.session, "again");
    t.team.setModels(t.project, t.session, "pm", [{ cli: "codex", model: "gpt-6-luna", effort: "low" }]);
    await t.team.send(t.project, t.session, "again");
    expect(t.calls[1].session).toBeUndefined();
    expect(t.calls[1].prompt).toContain("[owner] again\n\n[pm] reply 1");
  });

  it("gives a caller each answer once", async () => {
    const t = fakeTeam((r, n) => ({ reply: ["@dev: build", "Built the thing.", "Done."][n - 1] }));
    await t.team.send(t.project, t.session, "go");
    expect(t.calls[2].prompt.split("Built the thing.")).toHaveLength(2);
  });

  it("says what is wrong when the skills folder cannot be used", async () => {
    const t = fakeTeam(() => ({ reply: "ok" }));
    t.store.setSkillsFolder(temp());
    await t.team.send(t.project, t.session, "go");
    expect(t.calls).toHaveLength(0);
    expect(t.chat().at(-1)).toContain("skills folder");
    expect(t.team.view(t.project, t.session).run.status).toBe("interrupted");
  });
});
