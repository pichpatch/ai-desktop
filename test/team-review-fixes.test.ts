// Regressions found in the review of PR #22, with a fake CLI and a fake GitHub.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isPending } from "../src/main/team/endings";
import { DEFAULTS } from "../src/main/team/commands";
import { hub } from "../src/main/team/github";
import { agreeable, harness, reviewing, say, type } from "./command-harness";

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
      if (!reviewing(spec)) return agreeable(spec, n);
      if (asked) return say("Fine.\nVerdict: accept");
      asked = true;
      return say("Needs owner: may the old setting break?");
    }, { labels: ["ready-to-implement"] });
    await type(h, "review-pr", "#11");
    expect(h.view().waits).toBe("owner");
    h.runner.message("yes, it may");
    await h.idle();
    const again = h.calls.filter(reviewing).at(-1)!.prompt;
    expect(again).toContain("may the old setting break?");
    expect(again).toContain("yes, it may");
  });

  it("counts only a placeholder as pending", () => {
    expect(["Pending: cybersecurity", "- Pending", "_Pending: design_"].map(isPending)).toEqual([true, true, true]);
    expect(isPending("Orders stay in pending state until paid.\nPending orders are listed.")).toBe(false);
  });

  it("marks its own draft PR ready after a review that your implement file runs, with no ask step", async () => {
    const h = harness((spec, n) => (spec.role === "qa" ? say("Fine.\nPR: #11\nVerdict: accept") : agreeable(spec, n)), {
      labels: ["ready-to-implement"],
      body: "Purpose: demo\nAC-1 works",
    });
    const commands = join(h.root, "commands");
    mkdirSync(commands, { recursive: true });
    writeFileSync(
      join(commands, "review-pr.yaml"),
      "name: review-pr\nabout: short\ntakes: pr\nsteps:\n  - {role: qa, fresh: true, review: true, fixer: dev, do: review the PR}\n",
    );
    writeFileSync(join(commands, "implement.yaml"), `${DEFAULTS.implement}  - {run: review-pr}\n`);
    await type(h, "implement", "#7");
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
