// /implement and /review-pr end to end with a fake CLI and a fake GitHub: no real model or gh is used.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Behave, harness, judging, press, reviewing, say, type } from "./command-harness";

const READY = { labels: ["ready-to-implement"], body: "Purpose: demo\nAC-1 works" };
const SECURE = { ...READY, body: `${READY.body}\n## Security\nSEC-1 no token in the log` };
const fullTest = (spec: { prompt: string }) => spec.prompt.includes("Run the full suite once");
const opensPr = (spec: { prompt: string }) => spec.prompt.includes("Run the push check");

/** A team that builds, opens PR #11, answers `answers` to the app's questions and accepts every review. */
const team =
  (answers: { ui?: string; sensitive?: string; screen?: string } = {}): Behave =>
  (spec) => {
    if (judging(spec)) {
      const key = spec.prompt.includes("what the user sees") ? "ui" : spec.prompt.includes("secrets") ? "sensitive" : "screen";
      return say(answers[key as "ui"] ?? "no");
    }
    if (reviewing(spec)) return say("Fine.\nVerdict: accept");
    if (spec.role === "qa") return say("Opened.\nPR: #11\nVerdict: accept");
    return say("Done.");
  };

describe("/my-doc", () => {
  it("has each role rewrite its documents on a new branch, then qa open the PR", async () => {
    const h = harness(team(), { pr: { closes: [] } });
    await type(h, "my-doc", "");
    expect(h.roles()).toEqual(["design", "dev", "cybersecurity", "qa", "design", "dev", "cybersecurity", "qa", "qa"]);
    expect(h.events[0]).toBe("branch");
    expect(h.pr.branch).toBe("ai-desktop/my-doc-run-1");
    // Every role works in the branch checkout, never in the project folder.
    expect(h.calls.every((call) => call.cwd.endsWith("run-1-work"))).toBe(true);
    expect(h.calls[0].prompt).toContain("The owner's request names nothing more.");
    expect(h.calls[0].prompt).toContain("every document of the project when it names none");
    // The stand-in qa names a PR in its first reply, so the last step is told to update that one.
    expect(h.calls[3].prompt).toContain("ai-desktop-run: run-1");
    expect(h.calls.at(-1)!.prompt).toContain("push the branch and open the PR ready for review");
    expect(h.view()).toMatchObject({ status: "done", pr: 11 });
  });

  it("passes the feature you name, and does not start without GitHub", async () => {
    const h = harness(team(), { pr: { closes: [] } });
    await type(h, "my-doc", "payment");
    expect(h.calls[0].prompt).toContain("The owner's request: payment");
    const none = harness(team(), { missing: "This repository has no GitHub remote." });
    await type(none, "my-doc", "");
    expect(none.calls).toEqual([]);
    expect(none.events).toEqual([]);
  });
});

describe("/implement (AC-18, AC-19, AC-20)", () => {
  it("stops on a draft before creating any branch", async () => {
    const h = harness(team());
    await type(h, "implement", "#7");
    expect(h.view().status).toBe("stopped");
    expect(h.calls).toEqual([]);
    expect(h.events).toEqual([]);
  });

  it("has dev confirm a brief when there is no Issue, and qa open the PR ready for review", async () => {
    const h = harness(team(), { pr: { closes: [] } });
    await type(h, "implement", "Add export");
    // The brief, the question about screens, the build, the test, the question about secrets, the PR.
    expect(h.roles()).toEqual(["dev", "dev", "dev", "qa", "dev", "qa"]);
    expect(h.calls[0].prompt).toContain("Never create an Issue");
    expect(h.calls[2].prompt).toContain("Confirmed brief: Done.");
    const open = h.calls.at(-1)!.prompt;
    expect(open).toContain("open it ready for review, not as a draft");
    expect(open).toContain("ai-desktop-run: run-1");
    expect(open).not.toContain("Closes #undefined");
    expect(h.view()).toMatchObject({ status: "done", pr: 11 });
    // The app marks nothing ready and offers no second review: /review-pr is yours to type.
    expect(h.events).not.toContain("pr ready 11");
    expect(h.calls.some(fullTest)).toBe(false);
  });

  it("orders design, build, test and the PR, in the branch checkout", async () => {
    const h = harness(team({ ui: "yes" }), READY);
    await type(h, "implement", "#7");
    expect(h.roles()).toEqual(["dev", "design", "dev", "qa", "dev", "qa"]);
    expect(h.events[0]).toBe("in-progress");
    expect(h.calls[2].prompt).toContain("Never push or open");
    expect(h.calls[2].cwd).toBe(join(h.sessionDir, "worktrees", "run-1-work"));
    expect(reviewing(h.calls[3])).toBe(true);
    expect(opensPr(h.calls[5])).toBe(true);
    expect(h.calls[5].prompt).toContain("Closes #7");
    expect(h.view().status).toBe("done");
  });

  it("has cybersecurity review before the PR when the Issue has SEC- lines, without asking", async () => {
    const h = harness(team(), SECURE);
    await type(h, "implement", "#7");
    expect(h.roles()).toEqual(["dev", "dev", "qa", "cybersecurity", "qa"]);
    expect(h.calls.filter(judging).map((c) => c.prompt.includes("secrets"))).toEqual([false]);
    expect(reviewing(h.calls[3])).toBe(true);
  });

  it("fixes change failures before opening a PR", async () => {
    let failed = false;
    const h = harness((spec, n) => {
      if (spec.role === "qa" && reviewing(spec) && !failed) {
        failed = true;
        return say("Case 2 failed\nVerdict: concerns");
      }
      return team()(spec, n);
    }, READY);
    await type(h, "implement", "#7");
    expect(h.roles().slice(1)).toEqual(["dev", "qa", "dev", "qa", "dev", "qa"]);
    expect(h.calls[3].prompt).toContain("Case 2 failed");
    expect(h.calls[3].prompt).toContain("Commit without pushing");
    expect(h.calls.filter(opensPr)).toHaveLength(1);
    expect(h.view()).toMatchObject({ status: "done", pr: 11 });
  });

  it("opens no PR while the test has concerns, and after Stop keeps the checkout", async () => {
    const h = harness((spec, nth) => (spec.role === "qa" && reviewing(spec) ? say("Verdict: concerns") : team()(spec, nth)), READY);
    await type(h, "implement", "#7");
    expect(h.view().status).toBe("round-limit");
    await press(h, "pass");
    expect(h.view().status).toBe("stopped");
    expect(h.calls.some(opensPr)).toBe(false);
    expect(h.events).not.toContain("remove work");
    expect(h.chat()).toContain("is kept at");
  });

  it("names a checkout that disappeared instead of blaming a model", async () => {
    const h = harness(team(), { ...READY, lose: true });
    await type(h, "implement", "#7");
    // Only the question about screens ran: it needs no checkout.
    expect(h.roles()).toEqual(["dev"]);
    expect(h.engine.view().waiting?.kind).toBe("problem");
    expect(h.engine.view().waiting?.text).toContain("-work is not there");
  });

  it("removes no checkout that an edited state file names outside the session", async () => {
    const h = harness((spec, n) => (reviewing(spec) ? say("Needs owner: which limit?") : team()(spec, n)), READY);
    await type(h, "implement", "#7");
    expect(h.view()).toMatchObject({ status: "waiting", waits: "owner" });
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
  const TOPIC = { pr: { closes: [], branch: "topic", files: ["src/renderer/team.ts"] } };

  it.each([
    ["yes", true],
    ["no", false],
  ])("IT-15 has design review only when a screen changed; screen %s", async (screen, runs) => {
    const h = harness(team({ screen }), TOPIC);
    await type(h, "review-pr", "#11");
    expect(h.roles().includes("design")).toBe(runs);
    expect(h.roles()).not.toContain("cybersecurity");
    expect(h.calls.find((c) => judging(c) && c.prompt.includes("Changed files"))!.prompt).toContain("src/renderer/team.ts");
    expect(h.view().waits).toBe("ask");
    expect(h.events).toContain("pr ready 11");
  });

  it("waits for you when the lead's yes or no cannot be read, and goes on with your answer", async () => {
    const h = harness(team({ screen: "Maybe, it depends." }), TOPIC);
    await type(h, "review-pr", "#11");
    expect(h.view()).toMatchObject({ status: "waiting", waits: "yesno" });
    expect(h.roles()).not.toContain("design");
    h.runner.message("perhaps");
    await h.idle();
    expect(h.view().waits).toBe("yesno");
    h.runner.message("yes");
    await h.idle();
    expect(h.roles()).toContain("design");
  });

  it("waits for every parallel reviewer, and sends design's findings to dev like any other", async () => {
    let found = false;
    const h = harness((spec, n) => {
      if (judging(spec)) return say("URL: http://localhost:3000\nyes");
      if (spec.role === "design" && !found) {
        found = true;
        return say("Spacing\nVerdict: concerns");
      }
      return team()(spec, n);
    }, TOPIC);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const run = h.deps.run;
    h.deps.run = (spec, update) => {
      const handle = run(spec, update);
      return spec.role === "qa" && h.calls.length <= 4 ? { ...handle, result: gate.then(() => handle.result) } : handle;
    };
    await type(h, "review-pr", "#11 security");
    const reviewers = h.calls.slice(-3);
    expect(reviewers.map((c) => c.role).sort()).toEqual(["cybersecurity", "design", "qa"]);
    expect(new Set(reviewers.map((c) => c.cwd)).size).toBe(3);
    expect(reviewers.find((c) => c.role === "design")!.prompt).toContain("Built app: http://localhost:3000");
    expect(h.events).not.toContain("pr ready 11");
    release();
    await h.idle();
    // dev fixes, then three new reviewers look again.
    expect(h.calls[4]).toMatchObject({ role: "dev" });
    expect(h.calls[4].prompt).toContain("Spacing");
    expect(h.calls.slice(-3).map((c) => c.role).sort()).toEqual(["cybersecurity", "design", "qa"]);
    expect(h.calls.slice(-3).map((c) => c.sessionId)).toEqual([undefined, undefined, undefined]);
    expect(h.events).toContain("pr ready 11");
  });

  it("waits when commits are not pushed", async () => {
    let held = true;
    const h = harness(team(), { ...TOPIC, unpushed: () => held });
    await type(h, "review-pr", "#11");
    expect(h.view()).toMatchObject({ status: "waiting", waits: "owner" });
    expect(h.view().why).toContain("are not pushed");
    expect(h.calls).toEqual([]);
    held = false;
    await press(h, "continue");
    expect(h.view().waits).toBe("ask");
  });

  it("rechecks a moved head with fresh reviewers before marking ready", async () => {
    const h = harness((spec, n) => {
      if (reviewing(spec)) h.pr.head = "ccccccc3";
      return team()(spec, n);
    }, TOPIC);
    await type(h, "review-pr", "#11");
    expect(h.calls.filter(reviewing).map((c) => c.sessionId)).toEqual([undefined, undefined]);
    expect(h.events).toContain("pr ready 11");
  });

  it("does not run a full test on a different commit", async () => {
    const h = harness(team(), TOPIC);
    await type(h, "review-pr", "#11");
    h.pr.head = "ddddddd4";
    await press(h, "option:0");
    expect(h.view().status).toBe("stopped");
    expect(h.calls.some(fullTest)).toBe(false);
  });

  it("runs security on request and reruns only failed cases after one confirmation", async () => {
    const h = harness((spec, n) => (fullTest(spec) ? say("Failure A\nVerdict: concerns") : team()(spec, n)), TOPIC);
    await type(h, "review-pr", "#11 security");
    expect(h.roles()).toEqual(["dev", "qa", "cybersecurity"]);
    await press(h, "option:0");
    await press(h, "option:0");
    expect(h.roles().slice(3)).toEqual(["qa", "dev"]);
    expect(h.calls.at(-1)?.prompt).toContain("Note: the full test was not run again after the fix. Fixed and rerun: {cases}.");
  });

  it("never retries a dispatched full test automatically after a CLI failure", async () => {
    const h = harness((spec, n) => (fullTest(spec) ? { error: "lost connection" } : team()(spec, n)), TOPIC);
    await type(h, "review-pr", "#11");
    await press(h, "option:0");
    expect(h.calls.filter(fullTest)).toHaveLength(1);
    expect(h.view().status).toBe("stopped");
  });

  it("runs fresh reviews after a fix and stops after three total rounds", async () => {
    let count = 0;
    const h = harness((spec, n) => (reviewing(spec) ? say("Finding " + ++count + "\nVerdict: concerns") : team()(spec, n)), TOPIC);
    await type(h, "review-pr", "#11");
    expect(h.view().status).toBe("round-limit");
    expect(h.calls.filter(reviewing).map((c) => c.sessionId)).toEqual([undefined, undefined, undefined]);
    expect(h.calls.filter((c) => c.prompt.includes("Fix blockers"))).toHaveLength(2);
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
