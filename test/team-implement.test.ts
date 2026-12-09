// /implement and /review-pr end to end with a fake CLI and a fake GitHub: no real model or gh is used.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RunSpec } from "../src/main/team/adapters";
import { type Behave, harness, press, say, type } from "./command-harness";

const READY = { labels: ["ready to implement"] };
const verdictRoles = ["code-reviewer", "issue-reviewer", "tech-lead", "qa-lead", "design-lead", "design-tester", "cyber-security"];

/** A team that builds, opens PR #11, answers `answers` to pm and accepts every review. */
const team =
  (answers: { ui?: string; sensitive?: string; frontend?: string } = {}): Behave =>
  (spec) => {
    if (spec.role === "pm") {
      const key = spec.prompt.includes("what the user sees") ? "ui" : spec.prompt.includes("secrets") ? "sensitive" : "frontend";
      return say(answers[key as "ui"] ?? "no");
    }
    if (spec.role === "po") return say("Created.\nIssue: #7");
    if (spec.role === "qa") return say("Opened.\nPR: #11");
    return say(verdictRoles.includes(spec.role) ? "Fine.\nVerdict: accept" : "Done.");
  };
const reviewTask = (spec: RunSpec) => spec.prompt.includes("check the PR against what you specified");

describe("/implement (AC-18, AC-19, AC-20)", () => {
  it("IT-13 runs /issue first for a draft and creates no branch, worktree or PR", async () => {
    const h = harness(team());
    await type(h, "implement", "#7");
    expect(h.chat()).toContain('Issue #7 is not "ready to implement", so /issue runs first.');
    expect(h.roles()).not.toContain("dev");
    expect(h.view().options).toEqual(["Review", "Keep draft"]);
    await press(h, "option:1");
    expect(h.view().status).toBe("done");
    expect(h.events).toEqual([]);
    expect(h.roles()).not.toContain("dev");
  });

  it("asks before building once /issue made it ready", async () => {
    const h = harness(team());
    await type(h, "implement", "#7");
    await press(h, "option:0");
    expect(h.view()).toMatchObject({ status: "waiting", options: ["Continue", "Stop here"] });
    expect(h.events).toContain("ready 7");
    expect(h.events).not.toContain("branch");
    await press(h, "option:0");
    expect(h.roles()).toContain("dev");
    expect(h.events).toContain("pr ready 11");
  });

  it("IT-14 has dev fix a lead's concern, rechecks the new head and marks the PR ready", async () => {
    let concern = true;
    let h!: ReturnType<typeof harness>;
    h = harness((spec, nth) => {
      if (spec.role === "tech-lead" && reviewTask(spec) && concern) {
        concern = false;
        return say("src/main.ts misses the limit.\nVerdict: concerns");
      }
      if (spec.role === "dev" && spec.prompt.includes("found these concerns")) h.pr.head = "bbbbbbb2";
      return team()(spec, nth);
    }, READY);
    await type(h, "implement", "#7");
    expect(h.roles()).toEqual([
      "pm", "dev", "qa", "code-reviewer", "code-reviewer",
      "tech-lead", "qa-lead", "design-lead", "dev", "tech-lead", "qa-lead", "design-lead",
      "pm", "pm", "code-reviewer", "code-reviewer",
    ]);
    expect(h.view()).toMatchObject({ status: "done", pr: 11 });
    expect(h.events.filter((e) => e === "pr ready 11")).toHaveLength(1);
    const dev = h.calls.find((c) => c.role === "dev")!;
    // The builders run in the branch checkout; the leads stay in the project folder and are not told to push.
    expect(dev.cwd).toBe(join(h.sessionDir, "worktrees", "run-1-work"));
    const lead = h.calls.find((c) => c.role === "tech-lead")!;
    expect(lead.cwd).toBe(h.root);
    expect(lead.prompt).not.toContain("git push");
    expect(dev.prompt).toContain(`git push origin HEAD:${h.pr.branch}`);
    expect(dev.prompt).toContain("Closes #7");
    // The recheck resumes each code reviewer's own session with what changed.
    const recheck = h.calls.at(-1)!;
    expect(recheck.sessionId).toBe("s1");
    expect(recheck.prompt).toContain("changed after the leads' review");
    expect(h.chat()).toContain("Merging it is yours.");
  });

  it("adds design only with UI, and skips the recheck when the leads changed nothing", async () => {
    const h = harness(team({ ui: "yes" }), READY);
    await type(h, "implement", "#7");
    expect(h.roles().slice(0, 4)).toEqual(["pm", "design", "dev", "qa"]);
    expect(h.roles().filter((r) => r === "code-reviewer")).toHaveLength(2);
    expect(h.view().status).toBe("done");
  });

  it("takes sensitive as yes from the Issue's security requirements", async () => {
    const h = harness(team(), { ...READY, body: "## Security\n\n- **SEC-1** only the owner.\n" });
    await type(h, "implement", "#7");
    expect(h.roles()).toContain("cyber-security");
    expect(h.calls.filter((c) => c.role === "pm" && c.prompt.includes("secrets"))).toEqual([]);
  });

  it("waits when the PR does not close the Issue, and when commits are not pushed", async () => {
    const h = harness(team(), { ...READY, pr: { closes: [] } });
    await type(h, "implement", "#7");
    expect(h.view()).toMatchObject({ status: "waiting", waits: "owner" });
    expect(h.view().why).toContain("no closing reference to Issue #7");
    expect(h.roles()).not.toContain("code-reviewer");
    h.pr.closes = [7];
    await press(h, "continue");
    expect(h.view().status).toBe("done");

    let held = true;
    const other = harness(team(), { ...READY, unpushed: () => held });
    await type(other, "implement", "#7");
    expect(other.view().why).toContain("are not pushed");
    held = false;
    await press(other, "continue");
    expect(other.view().status).toBe("done");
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

  it("sends a commit a lead pushed back to code-reviewer before marking ready", async () => {
    let h!: ReturnType<typeof harness>;
    let pushed = false;
    h = harness((spec, nth) => {
      if (spec.role === "qa-lead" && reviewTask(spec) && !pushed) {
        pushed = true;
        h.pr.head = "ccccccc3";
      }
      return team()(spec, nth);
    }, READY);
    await type(h, "implement", "#7");
    expect(h.roles().filter((r) => r === "code-reviewer")).toHaveLength(4);
    expect(h.view().status).toBe("done");
    expect(h.events).toContain("pr ready 11");
  });

  it("leaves the PR a draft when it changed after the last review", async () => {
    let h!: ReturnType<typeof harness>;
    h = harness((spec, nth) => {
      if (spec.role === "pm" && spec.prompt.includes("Changed files")) h.pr.head = "ddddddd4";
      return team()(spec, nth);
    }, READY);
    await type(h, "implement", "#7");
    expect(h.events).not.toContain("pr ready 11");
    expect(h.chat()).toContain("so it stays a draft");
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
    expect(h.chat()).toContain("the leads are skipped");
    expect(h.roles()).not.toContain("tech-lead");
    expect(h.roles().includes("design-tester")).toBe(runs);
    expect(h.calls.find((c) => c.role === "pm" && c.prompt.includes("Changed files"))!.prompt).toContain("src/renderer/team.ts");
    expect(h.view().status).toBe("done");
    expect(h.events).not.toContain("pr ready 11");
  });

  it("runs the three leads and security from the Issue and the PR, and never marks it ready", async () => {
    const h = harness(team({ sensitive: "yes" }), { pr: { branch: "topic" } });
    await type(h, "review-pr", "#11");
    expect(h.roles()).toEqual(["tech-lead", "qa-lead", "design-lead", "pm", "cyber-security", "pm"]);
    const lead = h.calls[0].prompt;
    expect(lead).toContain("ROLE FILE OF tech-lead");
    expect(lead).toContain("The Issue is #7");
    expect(lead).toContain("The pull request is #11");
    // The checkout is ensured before each step and removed at the end.
    expect([...new Set(h.events)]).toEqual(["open branch", "remove work"]);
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
