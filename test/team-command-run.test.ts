// Commands end to end with a fake CLI and a fake GitHub: no real model or gh is used.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Update } from "../src/main/team/adapters";
import { MAX_COMMAND_RUNS } from "../src/main/team/command-run";
import { saveCommand } from "../src/main/team/commands";
import { agreeable, type Answer, harness, press, reviewing, say, type } from "./command-harness";

describe("/issue (AC-11, AC-13)", () => {
  it("runs the default steps in order, then asks; review leads to ready and removes the checkouts", async () => {
    const h = harness(agreeable);
    await type(h, "issue", "add dark mode");
    // dev writes the whole Issue; it asks design or cybersecurity itself when its skill says so.
    expect(h.roles()).toEqual(["dev"]);
    expect(h.view()).toMatchObject({ status: "waiting", waits: "ask", options: ["Review", "Keep draft"], issue: 7 });
    expect(h.calls[0].prompt).toContain("ai-desktop-run: run-1");
    expect(h.events).toEqual([]);
    await press(h, "option:0");
    expect(h.view().status).toBe("done");
    const reviewers = h.calls.slice(1);
    expect(reviewers.map(c => c.role)).toEqual(["qa"]);
    expect(reviewers[0].sessionId).toBeUndefined();
    expect(reviewers[0].prompt).toContain("without comments");
    expect(h.events).toEqual(["add 1", "ready 7", "remove 1"]);
  });

  it("routes a role question back to the same session before continuing", async () => {
    let asked = false;
    const h = harness(() => {
      if (!asked) {
        asked = true;
        return say("Which customers?\nResult: waiting for user");
      }
      return say("Created.\nIssue: #7");
    });
    await type(h, "issue", "idea");
    expect(h.view().replyRole).toBe("dev");
    expect(h.roles()).toEqual(["dev"]);
    h.runner.message("Retail only");
    await h.idle();
    expect(h.calls[1]).toMatchObject({role:"dev", sessionId:"s1"});
    expect(h.calls[1].prompt).toContain("Retail only");
    expect(h.view().waits).toBe("ask");
    expect(readFileSync(join(h.sessionDir,"lifecycle.jsonl"),"utf8")).not.toContain("Retail only");
  });

  it("keeps a draft when you say so", async () => {
    const h = harness(agreeable);
    await type(h, "issue", "idea");
    await press(h, "option:1");
    expect(h.view().status).toBe("done");
    expect(h.events).toEqual([]);
  });

  it("rejects an incomplete body before any reviewer runs", async () => {
    const h = harness(agreeable, {body: "## Security\nPending: cybersecurity"});
    await type(h, "review-issue", "#7");
    expect(h.view().status).toBe("stopped");
    expect(h.roles()).toEqual([]);
  });

  it("has dev finish the draft you name instead of making a second Issue", async () => {
    const h = harness(agreeable, { body: "## Why\nx\n## Security\nPending: cybersecurity\n" });
    await type(h, "issue", "#7");
    expect(h.roles()).toEqual(["dev"]);
    expect(h.calls[0].prompt).toContain("The Issue is #7");
    expect(h.calls[0].prompt).toContain("Read the current body first");
    expect(h.calls[0].prompt).not.toContain("No Issue exists yet");
  });

  it("asks for the input when typed alone", async () => {
    const h = harness(agreeable);
    await type(h, "issue");
    expect(h.view()).toMatchObject({ status: "waiting", waits: "input" });
    expect(h.runner.message("add dark mode")).toBe(true);
    await h.idle();
    expect(h.calls[0].prompt).toContain("add dark mode");
  });
});

describe("starting and stopping (AC-07, AC-09, AC-15, SEC-1)", () => {
  it("IT-04 starts nothing for an unknown command, a second one, or /implement in a reply", async () => {
    const h = harness(() => say("/issue now\n/implement #3"));
    await type(h, "nothing");
    expect(h.chat()).toContain("There is no command /nothing.");
    h.engine.send("what next?");
    await h.engine.settled();
    expect(h.roles()).toEqual(["design"]);
    expect(h.runner.view()).toBeUndefined();
    const busy = harness(() => "hang");
    await type(busy, "issue", "a");
    await type(busy, "issue", "b");
    expect(busy.chat()).toContain("/issue is still running");
    expect(busy.calls).toHaveLength(1);
  });

  it("IT-03 shows no-model when every model of a role is signed out, and Try again continues", async () => {
    let signedIn = false;
    // dev's model is signed out until you sign in.
    const h = harness(agreeable, { ready: () => signedIn });
    await type(h, "issue", "#7");
    expect(h.view()).toMatchObject({ status: "no-model", blocked: true });
    expect(h.notes).toContain("/issue: no model is available");
    signedIn = true;
    h.engine.tryAgain();
    await h.idle();
    expect(h.view()).toMatchObject({ status: "waiting", waits: "ask" });
  });

  it("takes turns in the project folder when there is no commit to check out", async () => {
    const h = harness(agreeable, { noCommit: true });
    await type(h, "review-issue", "#3");
    expect(h.calls.map((c) => c.cwd)).toEqual([h.root]);
    expect(h.events).toEqual(["ready 3"]);
  });

  it("starts no role call that was still waiting for gh when you pressed Stop", async () => {
    let release!: () => void;
    let held = false;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const h = harness(agreeable, { find: () => (held ? gate.then(() => undefined) : undefined) });
    held = true;
    await type(h, "issue", "idea");
    await press(h, "stop");
    release();
    await h.idle();
    h.engine.send("@qa hello");
    await h.engine.settled();
    expect(h.roles()).toEqual(["qa"]);
    expect(h.view().status).toBe("stopped");
  });

  it("ignores Close while a command runs, and drops a saved command it could not have written", async () => {
    const h = harness(() => "hang");
    await type(h, "issue", "idea");
    await press(h, "close");
    expect(h.view().status).toBe("running");
    h.runner.shutdown();
    h.engine.shutdown();
    const file = join(h.sessionDir, "command.yaml");
    writeFileSync(file, readFileSync(file, "utf8").replace(/^worktrees: \[\]$/m, "worktrees: [/etc/not-a-worktree]"));
    const again = h.start();
    expect(again.runner.view()).toBeUndefined();
    expect(again.engine.view().chat.at(-1)!.text).toContain("could not be read");
  });

  it("takes the draft's number also when you give it after the question", async () => {
    const h = harness(agreeable, { body: "## Why\nx\n" });
    await type(h, "issue");
    h.runner.message("#7");
    await h.idle();
    expect(h.roles()).toEqual(["dev"]);
    expect(h.calls[0].prompt).toContain("The Issue is #7");
    expect(h.view()).toMatchObject({ waits: "ask", issue: 7 });
  });

  it("IT-11 says what is missing and runs nothing", async () => {
    const h = harness(agreeable, { missing: "This repository has no GitHub remote." });
    await type(h, "issue", "idea");
    expect(h.chat()).toContain("/issue did not start. This repository has no GitHub remote.");
    expect(h.calls).toEqual([]);
    expect(h.runner.view()).toBeUndefined();
  });

  it("runs with one registered model", async () => {
    const h = harness(agreeable);
    h.engine.setModels("qa", [{ cli: "claude", model: "m", effort: "" }]);
    await type(h, "review-issue", "#3");
    expect(h.calls.map(c => c.choice.model)).toEqual(["m"]);
  });

  it("Pause then Stop ends the running role and frees the session", async () => {
    const h = harness(agreeable);
    const first = h.start(() => "hang");
    await first.runner.start("issue", "idea");
    await h.idle();
    await first.runner.act("pause");
    expect(first.runner.view()!.status).toBe("paused");
    await first.runner.act("stop");
    await h.idle();
    expect(first.runner.view()!.status).toBe("stopped");
    expect(first.engine.view().queued).toBe(0);
  });

  it("a paused command keeps the finished reply and goes on at the next step", async () => {
    let end!: () => void;
    const h = harness(agreeable);
    const gate = new Promise<void>((resolve) => (end = resolve));
    const slow = h.start(agreeable);
    const run = slow.deps.run;
    slow.deps.run = (spec, onUpdate) => {
      const handle = run(spec, onUpdate);
      return spec.role === "dev" ? { ...handle, result: gate.then(() => handle.result) } : handle;
    };
    await slow.runner.start("issue", "idea");
    await h.idle();
    await slow.runner.act("pause");
    end();
    await h.idle();
    expect(h.roles()).toEqual(["dev"]);
    expect(slow.runner.view()).toMatchObject({ status: "paused", issue: 7 });
    await slow.runner.act("resume");
    await h.idle();
    // dev is not asked again: its finished reply counts.
    expect(h.roles()).toEqual(["dev"]);
    expect(slow.runner.view()).toMatchObject({ status: "waiting", waits: "ask" });
  });

  it("IT-05 is paused after a quit and resumes at the same step without redoing step 1", async () => {
    const h = harness((spec, nth) => (spec.role === "qa" ? "hang" : agreeable(spec, nth)));
    saveCommand(join(h.root, "commands"), "two", "name: two\nabout: two steps\nsteps:\n  - {role: dev, do: first}\n  - {role: qa, do: second}\n  - {role: design, do: third}\n");
    await type(h, "two");
    expect(h.roles()).toEqual(["dev", "qa"]);
    h.runner.shutdown();
    h.engine.shutdown();
    await h.idle();
    h.calls.length = 0;
    const again = h.start(agreeable);
    expect(again.runner.view()).toMatchObject({ status: "paused", name: "two" });
    expect(h.calls).toEqual([]);
    await again.runner.act("resume");
    await h.idle();
    expect(h.roles()).toEqual(["qa", "design"]);
  });

  it("IT-20 finds the Issue made before a quit by its run line, so there is no second one", async () => {
    let made: number | undefined;
    const h = harness(() => "hang", { found: () => made });
    await type(h, "issue", "idea");
    h.runner.shutdown();
    h.engine.shutdown();
    await h.idle();
    made = 9;
    h.calls.length = 0;
    const again = h.start(() => say("It was already there."));
    await again.runner.act("resume");
    await h.idle();
    expect(again.runner.view()).toMatchObject({ issue: 9, waits: "ask" });
    expect(h.roles()).toEqual(["dev"]);
    expect(h.calls[0].prompt).toContain("The Issue is #9");
    expect(h.calls[0].prompt).not.toContain("No Issue exists yet");
  });
});

describe("/review-issue (AC-12, AC-14, AC-16)", () => {
  const concerns = (part: string): Answer => say(`Part: ${part}\nThis is missing.\nVerdict: concerns`);

  it("IT-08 stops at the round limit after 3 rounds; cannot bypass missing acceptance", async () => {
    const h = harness((spec, nth) => (reviewing(spec) ? concerns("Approach") : agreeable(spec, nth)));
    await type(h, "review-issue", "#3");
    expect(h.view()).toMatchObject({ status: "round-limit", round: "round 3 of 3" });
    expect(h.calls.filter(reviewing).map((c) => c.role)).toEqual(["qa", "qa", "qa"]);
    // dev fixes after rounds 1 and 2, then sums up for you.
    expect(h.calls.filter((c) => !reviewing(c)).map((c) => c.role)).toEqual(["dev", "dev", "dev"]);
    expect(h.calls.at(-1)!.prompt).toContain("did not agree after 3 rounds");
    expect(h.events.filter((e) => e.startsWith("ready"))).toEqual([]);
    await press(h, "pass");
    expect(h.view().status).toBe("stopped");
    expect(h.events).not.toContain("ready 3");
  });

  it("starts fresh each round without prior findings", async () => {
    let round = 0;
    const h = harness((spec, nth) => {
      if (!reviewing(spec)) return say(spec.role === "dev" ? "I added the limit." : "ok");
      round++;
      return { reply: round <= 2 ? "Part: Approach\nx\nVerdict: concerns" : "Verdict: accept", sessionId: `r${spec.choice.cli}` };
    });
    await type(h, "review-issue", "#3");
    const second = h.calls.filter(reviewing)[2];
    expect(second.sessionId).toBeUndefined();
    expect(second.prompt).not.toContain("I added the limit.");
    expect(second.prompt).toContain("ROLE FILE");
    expect(h.view().status).toBe("done");
  });

  it("IT-09 does not pass without an answer; Try again continues when the model is back", async () => {
    let limited = true;
    const h = harness((spec, nth) => (reviewing(spec) && limited ? { limit: {} } : agreeable(spec, nth)));
    await type(h, "review-issue", "#3");
    expect(h.view()).toMatchObject({ status: "too-few-answers", unavailable: ["opencode · opencode-go/hy4-flash"] });
    expect(h.events.filter((e) => e.startsWith("ready"))).toEqual([]);
    limited = false;
    await press(h, "try-again");
    expect(h.view().status).toBe("done");
    expect(h.calls.filter(reviewing)).toHaveLength(2);
    expect(h.events).toContain("ready 3");
  });

  it("IT-10 asks once for a missing verdict, then waits for retry", async () => {
    const h = harness((spec, nth) => (reviewing(spec) ? say("Looks odd.") : agreeable(spec, nth)));
    await type(h, "review-issue", "#3");
    const first = h.calls.filter((c) => c.role === "qa");
    expect(first[1].prompt).toContain("End your reply with exactly");
    expect(h.view().status).toBe("too-few-answers");
  });

  it("IT-19 sends concerns about two parts to both owners in turn", async () => {
    let asked = 0;
    const h = harness((spec, nth) => {
      if (!reviewing(spec)) return say("fixed");
      asked++;
      if (asked > 1) return say("Verdict: accept");
      return concerns("Approach\nMissing AC-1");
    });
    const file = "name: review-issue\nabout: by part\ntakes: issue\nsteps:\n  - {role: qa, fresh: true, review: true, fixer: owner-of-part, do: read the Issue}\n";
    saveCommand(join(h.root, "commands"), "review-issue", file);
    await type(h, "review-issue", "#3");
    expect(h.calls.filter(reviewing)[0].prompt).toContain("Before each concern write `Part: name`");
    // A concern about AC- lines is also qa's; parts are fixed in the order of the Issue.
    expect(h.calls.filter((c) => !reviewing(c)).map((c) => c.role)).toEqual(["qa", "dev"]);
    expect(h.view().status).toBe("done");
  });

  it("waits when a fixer says you are needed, and passes your answer on", async () => {
    let fixed = 0;
    const h = harness((spec) => {
      if (reviewing(spec)) return fixed < 2 ? concerns("Approach") : say("Verdict: accept");
      fixed++;
      return say(fixed === 1 ? "Needs owner: which database?" : "done");
    });
    await type(h, "review-issue", "#3");
    expect(h.view()).toMatchObject({ status: "waiting", waits: "owner", why: "dev — which database?" });
    expect(h.runner.message("SQLite")).toBe(true);
    await h.idle();
    expect(h.calls.filter((c) => !reviewing(c))[1].prompt).toContain("SQLite");
    expect(h.view().status).toBe("done");
  });

  it("IT-12 waits before the 61st run and restarts the count on Continue", async () => {
    const h = harness((spec) => say("ok"));
    const steps = Array.from({ length: 20 }, () => "  - {role: [dev, design, qa, cybersecurity], do: x}").join("\n");
    saveCommand(join(h.root, "commands"), "long", `name: long\nabout: many runs\nsteps:\n${steps}\n`);
    await h.runner.start("long", "");
    await h.idle();
    expect(h.calls).toHaveLength(MAX_COMMAND_RUNS);
    expect(h.view()).toMatchObject({ status: "waiting", waits: "ceiling" });
    await press(h, "continue");
    expect(h.calls).toHaveLength(80);
    expect(h.view().status).toBe("done");
    // 80 runs, each saved to disk: about 2s alone, over the default 5s on a busy machine.
  }, 20_000);
});

describe("what a command records (AC-17, AC-31, AC-32)", () => {
  const SECRET = "SECRET-WORDS";

  it("logs the listed events without any prompt or reply text, and notifies in fixed words", async () => {
    const h = harness((spec) => say(reviewing(spec) ? `${SECRET}\nVerdict: accept` : SECRET));
    await type(h, "review-issue", "#3");
    expect(h.log().map((l) => l.event)).toEqual(["command.start", "step.start", "round.end", "step.end", "command.stop"]);
    expect(JSON.stringify(h.log())).not.toContain(SECRET);
    expect(h.notes).toEqual(["/review-issue is done"]);
  });

  it("counts tokens for three fresh reviews, and says when some are unknown", async () => {
    let round = 0;
    const h = harness((spec) => {
      if (!reviewing(spec)) return say("fixed");
      round++;
      const verdict = round <= 2 ? "Part: Design\nVerdict: concerns" : "Verdict: accept";
      const tokens: Update = spec.choice.cli === "codex" ? { tokens: 100 * Math.ceil(round / 2), total: true } : { tokens: 1000 };
      return { reply: verdict, sessionId: spec.choice.cli, updates: [tokens] };
    });
    await type(h, "review-issue", "#3");
    expect(h.view().tokens).toBe("3,000 tokens · some unknown");
  });

  it("names no model's reply in the notification when it waits", async () => {
    const h = harness((spec, nth) => (spec.role === "dev" ? say(`Needs owner: ${SECRET}`) : agreeable(spec, nth)));
    await type(h, "issue", "idea");
    expect(h.notes).toEqual(["/issue: waiting for the owner"]);
  });
});
