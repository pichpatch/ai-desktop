// Regressions found in the review of PR #22, with a fake CLI and a fake GitHub.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isPending, qaRecorded } from "../src/main/team/endings";
import { hub } from "../src/main/team/github";
import { agreeable, harness, press, say, type } from "./command-harness";

describe("review of PR #22", () => {
  it("does not take a request that starts with a number as an Issue number", async () => {
    const h = harness(agreeable);
    await type(h, "implement", "2 new buttons");
    expect(h.view().issue).toBeUndefined();
    expect(h.calls[0].prompt).toContain("2 new buttons");
  });

  it("tells a fresh reviewer the answer to its question", async () => {
    let asked = false;
    const h = harness((spec, n) => {
      if (spec.role !== "code-reviewer") return agreeable(spec, n);
      if (asked) return say("Fine.\nVerdict: accept");
      asked = true;
      return say("Needs owner: may the old setting break?");
    }, { labels: ["ready-to-implement"] });
    await type(h, "review-pr", "#11");
    expect(h.view().waits).toBe("owner");
    h.runner.message("yes, it may");
    await h.idle();
    const again = h.calls.filter((c) => c.role === "code-reviewer").at(-1)!.prompt;
    expect(again).toContain("may the old setting break?");
    expect(again).toContain("yes, it may");
  });

  it("counts only a recorded pass as QA, and only a placeholder as pending", () => {
    expect(["passed", "QA: passed", "**QA:** ✅", "- QA result: ✅ passed."].map(qaRecorded)).toEqual([true, true, true, true]);
    expect(["QA has not passed yet", "QA: not passed", "QA will mark it passed later"].map(qaRecorded)).toEqual([false, false, false]);
    expect(["Pending: tech-lead", "- Pending", "_Pending: po_"].map(isPending)).toEqual([true, true, true]);
    expect(isPending("Orders stay in pending state until paid.\nPending orders are listed.")).toBe(false);
  });

  it("marks the PR ready for a review-pr file from before fresh reviewers", async () => {
    const h = harness((spec, n) => (["code-reviewer", "qa", "design-lead"].includes(spec.role) ? say("Fine.\nPR: #11\nVerdict: accept") : agreeable(spec, n)), {
      labels: ["ready-to-implement"],
      body: "Purpose: demo\nAC-1 works",
    });
    mkdirSync(join(h.root, "commands"), { recursive: true });
    writeFileSync(
      join(h.root, "commands", "review-pr.yaml"),
      "name: review-pr\nabout: old\ntakes: pr\nsteps:\n  - {role: code-reviewer, all: true, review: true, fixer: dev, do: review the PR}\n",
    );
    await type(h, "implement", "#7");
    for (let i = 0; i < 3 && h.view().status === "waiting"; i++) await press(h, "option:0");
    expect(h.view().status).toBe("done");
    expect(h.events).toContain("pr ready 11");
  });

  it("leaves a checkout at the PR head alone, whatever untracked files it holds", async () => {
    const ran: string[] = [];
    await hub(async (_program, args) => {
      ran.push(args.join(" "));
      return args.includes("rev-parse") ? "aaaaaaa1\n" : "?? screenshot.png\n";
    }).syncHead!("/work", "aaaaaaa1");
    expect(ran).toEqual(["rev-parse HEAD"]);
  });
});
