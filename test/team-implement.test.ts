// /implement and /review-pr end to end with a fake CLI and a fake GitHub: no real model or gh is used.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RunSpec } from "../src/main/team/adapters";
import { type Behave, harness, press, say, type } from "./command-harness";

const READY = { labels: ["ready-to-implement"], body: "Purpose: demo\nAC-1 works" };
const verdictRoles = ["code-reviewer", "issue-reviewer", "tech-lead", "qa-lead", "design-lead", "design-tester", "cybersecurity"];

/** A team that builds, opens PR #11, answers `answers` to pm and accepts every review. */
const team =
  (answers: { ui?: string; sensitive?: string; frontend?: string } = {}): Behave =>
  (spec) => {
    if (spec.role === "pm") {
      const key = spec.prompt.includes("what the user sees") ? "ui" : spec.prompt.includes("secrets") ? "sensitive" : "frontend";
      return say(answers[key as "ui"] ?? "no");
    }
    if (spec.role === "po") return say("Created.\nIssue: #7");
    if (spec.role === "qa" || spec.role === "qa-lead") return say("Opened.\nPR: #11\nVerdict: accept");
    return say(verdictRoles.includes(spec.role) ? "Fine.\nVerdict: accept" : "Done.");
  };
describe("/implement (AC-18, AC-19, AC-20)", () => {
  it("stops on a draft before creating any branch", async () => {
    const h = harness(team());
    await type(h, "implement", "#7");
    expect(h.view().status).toBe("stopped");
    expect(h.calls).toEqual([]);
    expect(h.events).toEqual([]);
  });

  it("has QA Lead create the draft when there is no Issue", async () => {
    const h = harness(team(), {pr: {closes: []}});
    await type(h, "implement", "Add export");
    expect(h.roles().slice(0, 2)).toEqual(["pm", "qa-lead"]);
    expect(h.calls[1].prompt).toContain("Create the draft PR");
    expect(h.calls[1].prompt).not.toContain("Closes #undefined");
    expect(h.view().options).toEqual(["Run full test", "Skip full test"]);
    expect(h.events).toContain("pr ready 11");
    await press(h, "option:1");
    expect(h.view().status).toBe("done");
    expect(h.calls.some(c => c.prompt.includes("Run the full suite once"))).toBe(false);
  });

  it("orders UI, QA preparation, build, change test and draft before one review", async () => {
    const h = harness(team({ ui: "yes" }), READY);
    await type(h, "implement", "#7");
    expect(h.roles()).toEqual(["pm","design","design-lead","tech-lead","qa","dev","qa","qa","pm","code-reviewer"]);
    expect(h.events[0]).toBe("in-progress");
    expect(h.calls[5].prompt).toContain("Never push or open");
    expect(h.calls[5].cwd).toBe(join(h.sessionDir,"worktrees","run-1-work"));
    expect(h.view().waits).toBe("ask");
    await press(h, "option:0");
    expect(h.calls.at(-1)?.prompt).toContain("Run the full suite once");
    expect(h.view().status).toBe("done");
  });

  it("fixes change failures before opening a PR", async () => {
    let failed = false;
    const h = harness((spec,n) => {
      if (spec.role === "qa" && spec.prompt.includes("Test only the change") && !failed) {
        failed = true;
        return say("Case 2 failed\nVerdict: concerns");
      }
      return team()(spec,n);
    }, READY);
    await type(h,"implement","#7");
    expect(h.roles().slice(1,7)).toEqual(["qa","dev","qa","dev","qa","qa"]);
    expect(h.events).toContain("pr ready 11");
  });

  it("waits for every parallel reviewer and asks design-lead about findings only", async () => {
    const h = harness((spec,n) => spec.role === "design-tester" ? say("Spacing\nVerdict: concerns") : team({frontend:"yes"})(spec,n),
      {...READY, body: READY.body + "\nSEC-1"});
    let release!: () => void;
    const gate = new Promise<void>(resolve => release = resolve);
    const run = h.deps.run;
    h.deps.run = (spec, update) => {
      const handle = run(spec, update);
      return spec.role === "code-reviewer" ? {...handle, result: gate.then(() => handle.result)} : handle;
    };
    await type(h,"implement","#7");
    const reviewers = h.calls.slice(-3);
    expect(reviewers.map(c => c.role).sort()).toEqual(["code-reviewer","cybersecurity","design-tester"]);
    expect(new Set(reviewers.map(c => c.cwd)).size).toBe(3);
    expect(h.events).not.toContain("pr ready 11");
    release();
    await h.idle();
    expect(h.roles().at(-1)).toBe("design-lead");
    expect(h.events).toContain("pr ready 11");
  });

  it("waits when the PR does not close the Issue, and when commits are not pushed", async () => {
    const h = harness(team(), { ...READY, pr: { closes: [] } });
    await type(h, "implement", "#7");
    expect(h.view()).toMatchObject({ status: "waiting", waits: "owner" });
    expect(h.view().why).toContain("no closing reference to Issue #7");
    expect(h.roles()).not.toContain("code-reviewer");
    h.pr.closes = [7];
    await press(h, "continue");
    expect(h.view().waits).toBe("ask");

    let held = true;
    const other = harness(team(), { ...READY, unpushed: () => held });
    await type(other, "implement", "#7");
    expect(other.view().why).toContain("are not pushed");
    held = false;
    await press(other, "continue");
    expect(other.view().waits).toBe("ask");
  });

  it("leaves the PR a draft while a review is open, and after Stop keeps the checkout", async () => {
    const h = harness((spec, nth) => (spec.role === "code-reviewer" ? say("Verdict: concerns") : team()(spec, nth)), READY);
    await type(h, "implement", "#7");
    expect(h.view().status).toBe("round-limit");
    await press(h, "stop");
    expect(h.events).not.toContain("pr ready 11");
    expect(h.events).not.toContain("remove work");
    expect(h.chat()).toContain("is kept at");
  });

  it("rechecks a moved head with fresh reviewers before marking ready", async () => {
    const h = harness((spec,n) => {
      if (spec.role === "code-reviewer") h.pr.head = "ccccccc3";
      return team()(spec,n);
    }, READY);
    await type(h, "implement", "#7");
    expect(h.calls.filter(c => c.role === "code-reviewer").map(c=>c.sessionId)).toEqual([undefined,undefined]);
    expect(h.events).toContain("pr ready 11");
  });

  it("does not run a full test on a different commit", async () => {
    const h = harness(team(), READY);
    await type(h, "implement", "#7");
    h.pr.head = "ddddddd4";
    await press(h,"option:0");
    expect(h.view().status).toBe("stopped");
    expect(h.calls.some(c => c.prompt.includes("Run the full suite once"))).toBe(false);
  });

  it("waits when the PR was not opened as a draft", async () => {
    const h = harness(team(), { ...READY, pr: { draft: false } });
    await type(h, "implement", "#7");
    expect(h.view().why).toContain("is not a draft");
    expect(h.roles()).not.toContain("code-reviewer");
  });

  it("names a checkout that disappeared instead of blaming a model", async () => {
    let h!: ReturnType<typeof harness>;
    h = harness(team(), { ...READY, lose: true });
    await type(h, "implement", "#7");
    expect(h.roles()).toEqual(["pm"]);
    expect(h.engine.view().waiting?.kind).toBe("problem");
    expect(h.engine.view().waiting?.text).toContain("-work is not there");
  });

  it("removes no checkout that an edited state file names outside the session", async () => {
    const h = harness(team(), { ...READY, pr: { closes: [] } });
    await type(h, "implement", "#7");
    const file = join(h.sessionDir, "command.yaml");
    const edited = readFileSync(file, "utf8").replace(/^worktrees: \[\]$/m, "worktrees: [/tmp/someone-elses]");
    writeFileSync(file, edited.replace(/path: .*$/m, "path: /tmp/elsewhere"));
    const again = h.start();
    await again.runner.act("stop");
    expect(h.chat()).not.toContain("/tmp/elsewhere");
    expect(h.events.filter((e) => e.startsWith("remove"))).toEqual([]);
  });
});

describe("/review-pr (AC-21, AC-22)", () => {
  it.each([
    ["yes", true],
    ["no", false],
  ])("IT-15 without a linked Issue skips the leads; frontend %s", async (frontend, runs) => {
    const h = harness(team({ frontend }), { pr: { closes: [], branch: "topic", files: ["src/renderer/team.ts"] } });
    await type(h, "review-pr", "#11");

    expect(h.roles()).not.toContain("tech-lead");
    expect(h.roles().includes("design-tester")).toBe(runs);
    expect(h.calls.find((c) => c.role === "pm" && c.prompt.includes("Changed files"))!.prompt).toContain("src/renderer/team.ts");
    expect(h.view().waits).toBe("ask");
    expect(h.events).toContain("pr ready 11");
  });

  it("runs security on request and reruns only failed cases after one confirmation", async () => {
    const h = harness((spec,n) => spec.role === "qa" && spec.prompt.includes("Run the full suite once")
      ? say("Failure A\nVerdict: concerns") : team()(spec,n), {pr: {branch:"topic"}});
    await type(h,"review-pr","#11 security");
    expect(h.roles()).toEqual(["pm","code-reviewer","cybersecurity"]);
    await press(h,"option:0");
    await press(h,"option:0");
    expect(h.roles().slice(3)).toEqual(["qa","dev"]);
    expect(h.calls.at(-1)?.prompt).toContain("Note: the full test was not run again after the fix. Fixed and rerun: {cases}.");
  });

  it("never retries a dispatched full test automatically after a CLI failure", async () => {
    const h = harness((spec,n) => spec.role === "qa" ? {error:"lost connection"} : team()(spec,n), {pr:{branch:"topic"}});
    await type(h,"review-pr","#11");
    await press(h,"option:0");
    expect(h.roles().filter(role => role === "qa")).toHaveLength(1);
    expect(h.view().status).toBe("stopped");
  });

  it("runs fresh reviews after a fix and stops after three total rounds", async () => {
    let count = 0;
    const h = harness((spec,n) => spec.role === "code-reviewer" ? say("Finding " + ++count + "\nVerdict: concerns") : team()(spec,n), {pr:{branch:"topic"}});
    await type(h,"review-pr","#11");
    expect(h.view().status).toBe("round-limit");
    expect(h.calls.filter(c => c.role === "code-reviewer").map(c => c.sessionId)).toEqual([undefined,undefined,undefined]);
    expect(h.roles().filter(r => r === "dev")).toHaveLength(2);
    expect(h.events).not.toContain("pr ready 11");
  });

  it("only transitions linked Issues after verifying a merge", async () => {
    const h = harness(team(), {labels:["in-progress"], pr:{merged:false}});
    await type(h,"implement","merged #11");
    expect(h.events).toEqual([]);
    h.pr.merged = true;
    await type(h,"implement","merged #11");
    expect(h.events).toEqual(["waiting-to-deploy"]);
    expect(h.roles()).toEqual(["dev"]);
  });

  it("refuses a PR from the default branch, so nothing is pushed there", async () => {
    const h = harness(team(), { pr: { branch: "main" } });
    await type(h, "review-pr", "#11");
    expect(h.view()).toMatchObject({ status: "stopped" });
    expect(h.view().why).toContain("default branch main");
    expect(h.calls).toEqual([]);
    expect(h.events).toEqual([]);
  });

  it("asks for a missing PR number and refuses a fork", async () => {
    const h = harness(team(), { pr: { fork: true } });
    await type(h, "review-pr");
    expect(h.view()).toMatchObject({ status: "waiting", waits: "input" });
    expect(h.runner.message("#11")).toBe(true);
    await h.idle();
    expect(h.view().status).toBe("stopped");
    expect(h.view().why).toContain("from a fork");
    expect(h.calls).toEqual([]);
  });
});
