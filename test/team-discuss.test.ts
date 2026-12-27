import { tmpdir } from "node:os";
// /brainstorm and /pentest with a fake CLI: no real model is used and nothing is tested for real.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { linkFolder } from "./stand-in";
import type { RunSpec } from "../src/main/team/adapters";
import { saveCommand } from "../src/main/team/commands";
import { assignedRoles, chosenModels, distinctModels, loopbackOnly, targetOf } from "../src/main/team/discuss";
import { type Behave, harness, press, say, type } from "./command-harness";

const MODELS: ModelChoice[] = [
  { cli: "claude", model: "a", effort: "" },
  { cli: "codex", model: "b", effort: "" },
  { cli: "claude", model: "a", effort: "high" },
];
const speaking = (spec: RunSpec) => spec.role !== "dev";
/** Everyone disagrees in round 1 and agrees after it; dev sums up. */
const agreeInRound2: Behave = (spec) => {
  if (spec.role === "dev") return say("Summary.");
  const first = spec.prompt.includes("This is round 1");
  return { reply: first ? "My view.\nVerdict: concerns" : "Agreed.\nVerdict: accept", sessionId: `${spec.choice.cli}-${spec.choice.model}` };
};
const answer = async (h: ReturnType<typeof harness>, text: string) => {
  expect(h.runner.message(text)).toBe(true);
  await h.idle();
};

describe("what you type", () => {
  it("reads chosen letters and roles, and names what is wrong", () => {
    const models = distinctModels([MODELS]);
    expect(models).toHaveLength(2);
    expect(chosenModels("a:qa, b", models)).toEqual([{ choice: models[0], role: "qa" }, { choice: models[1], role: undefined }]);
    expect(chosenModels("a a", models)).toContain("at least 2");
    expect(chosenModels("a z", models)).toContain('"z"');
    expect(chosenModels("a:boss b", models)).toContain("no role named boss");
    expect(assignedRoles("a: design\nb) `qa`\nc: nobody", chosenModels("a b", models) as never)).toMatchObject([
      { role: "design" },
      { role: "qa" },
    ]);
  });

  it.each(["localhost", "http://localhost:3000/x", "127.0.0.1:8080", "::1", "[::1]:80", "shop.test", "a.b.localhost"])(
    "SEC-3 %s is on this machine",
    (target) => expect(targetOf(target)).toMatchObject({ local: true }),
  );
  it.each([
    ["shop.test", true],
    ["a.b.localhost", true],
    ["localhost", true],
    ["http://localhost:3000/x", true],
    ["127.0.0.1:8080", false],
    ["[::1]:80", false],
  ])("SEC-3 %s is a name that must be looked up: %s", (target, named) => expect(targetOf(target as string)?.named).toBe(named));
  it.each([
    [["127.0.0.1"], true],
    [["127.0.0.1", "::1"], true],
    [["127.8.9.10"], true],
    [["127.0.0.1", "93.184.216.34"], false],
    [["10.0.0.5"], false],
    [[], false],
  ])("SEC-3 a name resolving to %j is on this machine: %s", async (addresses, local) =>
    expect(await loopbackOnly("shop.test", async () => (addresses as string[]).map((address) => ({ address })))).toBe(local),
  );
  it("SEC-3 a name that cannot be looked up is not on this machine", async () =>
    expect(await loopbackOnly("shop.test", async () => Promise.reject(new Error("ENOTFOUND")))).toBe(false));
  it.each([
    "shop.example.com",
    "http://192.168.1.10",
    "10.0.0.1",
    "localhost.example.com",
    "127.1",
    "https://example.com/localhost",
    "test",
    "my.test.example.com",
  ])("SEC-3 %s needs your yes", (target) => expect(targetOf(target)).toMatchObject({ local: false }));
  it.each([
    "localhost and shop.example.com",
    "http://localhost@shop.example.com",
    "localhost\\@x.com",
    "",
    "http://",
    "shop.example.com:443/x://localhost",
    "evil.com://localhost",
    "ftp:x://127.0.0.1",
    "a.b.c:/x://a.localhost",
  ])(
    "SEC-3 %s is not one target",
    (target) => expect(targetOf(target)).toBeUndefined(),
  );
});

describe("/brainstorm (AC-23, AC-24)", () => {
  it("IT-16 runs 2 rounds with 2 summaries, each model resuming its session", async () => {
    const h = harness(agreeInRound2);
    await type(h, "brainstorm", "a logo");
    expect(h.view()).toMatchObject({ status: "waiting", waits: "participants" });
    expect(h.chat()).toMatch(/a\) \w+ · \S+/);
    expect(h.calls).toEqual([]);
    await answer(h, "a");
    expect(h.chat()).toContain("at least 2 different models");
    await answer(h, "a b c:qa");
    expect(h.view().status).toBe("done");
    const speakers = h.calls.filter(speaking);
    expect(speakers).toHaveLength(6);
    expect(h.calls.filter((c) => c.role === "dev")).toHaveLength(2);
    expect(speakers[0].prompt).toContain("running as the model");
    expect(speakers[0].prompt).toContain("The topic: a logo");
    expect(speakers[2].prompt).toContain("ROLE FILE OF qa");
    // The second round resumes each session and sends the others' words with dev's summary.
    expect(speakers.slice(3).every((c) => c.sessionId)).toBe(true);
    expect(speakers[3].prompt).toContain("My view.");
    expect(speakers[3].prompt).toContain("dev's summary");
    expect(speakers[3].prompt).not.toContain("The topic: a logo");
  });

  it("stops after 3 rounds without agreement; you close it", async () => {
    const h = harness((spec) => say(spec.role === "dev" ? "Report." : "No.\nVerdict: concerns"));
    await type(h, "brainstorm", "a logo");
    await answer(h, "a b");
    expect(h.view()).toMatchObject({ status: "round-limit", round: "round 3 of 3" });
    expect(h.calls.filter(speaking)).toHaveLength(6);
    await press(h, "pass");
    expect(h.view().status).toBe("done");
  });

  it("needs 2 answers, and lets you choose others", async () => {
    const h = harness((spec, nth) => (spec.choice.cli === "codex" ? { limit: {} } : agreeInRound2(spec, nth)));
    await type(h, "brainstorm", "a logo");
    await answer(h, "a b");
    expect(h.view().status).toBe("too-few-answers");
    await press(h, "choose-again");
    expect(h.view().waits).toBe("participants");
  });

  it("reads the Issue for #N and shows each model's role", async () => {
    const h = harness((spec, nth) =>
      spec.role === "dev" && spec.prompt.includes("Give each participant a role") ? say("a: design\nb: qa") : agreeInRound2(spec, nth),
    );
    await type(h, "brainstorm", "#7");
    await answer(h, "a b");
    expect(h.chat()).toMatch(/Taking part: .* as design, .* as qa\./);
    expect(h.calls.find((c) => c.role === "design")!.prompt).toContain("The topic is Issue #7");
  });
});

describe("/pentest (AC-25)", () => {
  it("IT-17 runs no model on a remote target before the typed yes naming it", async () => {
    const h = harness(agreeInRound2);
    await type(h, "pentest", "shop.example.com");
    expect(h.view()).toMatchObject({ status: "waiting", waits: "target" });
    for (const words of ["yes", "ok", "yes other.example.com", "yes shop.example.com please"]) await answer(h, words);
    await press(h, "continue");
    expect(h.calls).toEqual([]);
    await answer(h, "yes shop.example.com");
    expect(h.calls.length).toBeGreaterThan(0);
    expect(h.calls[0].prompt).toContain("The target is shop.example.com. Test only this target.");
  });

  it("asks for the yes again after a restart, even if the saved file says it was given", async () => {
    const h = harness(() => "hang");
    await type(h, "pentest", "shop.example.com");
    h.runner.message("yes shop.example.com");
    await h.idle();
    h.runner.shutdown();
    h.calls.length = 0;
    const again = h.start(agreeInRound2);
    await again.runner.act("resume");
    await h.idle();
    expect(again.runner.view()).toMatchObject({ status: "waiting", waits: "target" });
    expect(h.calls).toEqual([]);
  });

  it("writes findings in the git-ignored .pentest folder, never in an Issue", async () => {
    const h = harness(agreeInRound2);
    await type(h, "pentest", "localhost");
    expect(h.roles()).toEqual(["cybersecurity"]);
    expect(h.calls[0].prompt).toContain(".pentest/");
    expect(h.calls[0].prompt).toContain(".gitignore");
    expect(h.calls[0].prompt).not.toContain("draft Issues");
  });

  it("SEC-3 a .test name that does not resolve to this machine waits for the yes naming it", async () => {
    const h = harness(agreeInRound2, { resolveLocal: async () => false });
    await type(h, "pentest", "shop.test");
    expect(h.view()).toMatchObject({ status: "waiting", waits: "target" });
    expect(h.calls).toEqual([]);
  });

  it("SEC-3 localhost that a hosts file points elsewhere waits for the yes naming it", async () => {
    const h = harness(agreeInRound2, { resolveLocal: async () => false });
    await type(h, "pentest", "localhost");
    expect(h.view()).toMatchObject({ status: "waiting", waits: "target" });
    expect(h.calls).toEqual([]);
  });

  it("SEC-3 the app adds .pentest/ to the project's .gitignore before the test, once", async () => {
    const h = harness(agreeInRound2);
    writeFileSync(join(h.root, ".gitignore"), "node_modules/");
    await type(h, "pentest", "localhost");
    expect(readFileSync(join(h.root, ".gitignore"), "utf8")).toBe("node_modules/\n.pentest/\n");
    await type(h, "pentest", "localhost");
    expect(readFileSync(join(h.root, ".gitignore"), "utf8").match(/\.pentest\//g)).toHaveLength(1);
  });

  it("SEC-3 git must really ignore .pentest, or the test does not run", async () => {
    const h = harness(agreeInRound2);
    const git = (...args: string[]) => execFileSync("git", ["-C", h.root, ...args], { stdio: "ignore" });
    git("init", "-q");
    // A later rule takes the folder back, so the line alone is not enough.
    writeFileSync(join(h.root, ".gitignore"), ".pentest/\n!.pentest/\n");
    await type(h, "pentest", "localhost");
    expect(h.calls.length).toBeGreaterThan(0);
    expect(readFileSync(join(h.root, ".gitignore"), "utf8")).toBe(".pentest/\n!.pentest/\n.pentest/\n");
    writeFileSync(join(h.root, ".pentest", "finding.md"), "x");
    git("add", "-f", ".pentest/finding.md");
    const before = h.calls.length;
    await type(h, "pentest", "localhost");
    expect(h.calls).toHaveLength(before);
    expect(h.chat()).toContain("already tracked by git");
  });

  it("SEC-3 a repository git cannot read, or a rule for only some files, is not taken as ignored", async () => {
    const broken = harness(agreeInRound2);
    writeFileSync(join(broken.root, ".git"), "gitdir: /nowhere\n");
    await type(broken, "pentest", "localhost");
    expect(broken.calls).toEqual([]);
    const partial = harness(agreeInRound2);
    execFileSync("git", ["-C", partial.root, "init", "-q"]);
    writeFileSync(join(partial.root, ".gitignore"), ".pentest/\n!.pentest/\n!.pentest/*.md\n");
    await type(partial, "pentest", "localhost");
    expect(readFileSync(join(partial.root, ".gitignore"), "utf8").endsWith(".pentest/\n")).toBe(true);
  });

  it("SEC-3 a project that is a link into a repository is still checked by git", async () => {
    const h = harness(agreeInRound2);
    const repository = mkdtempSync(join(tmpdir(), "aid-linked-"));
    mkdirSync(join(repository, "app"));
    execFileSync("git", ["-C", repository, "init", "-q"]);
    // A tracked finding, which only git can know about.
    mkdirSync(join(repository, "app", ".pentest"));
    writeFileSync(join(repository, "app", ".pentest", "finding.md"), "x");
    execFileSync("git", ["-C", repository, "add", "-f", "app/.pentest/finding.md"]);
    // The session files are in the project folder too, so they move with it.
    cpSync(h.root, join(repository, "app"), { recursive: true });
    rmSync(h.root, { recursive: true, force: true });
    linkFolder(join(repository, "app"), h.root);
    await type(h, "pentest", "localhost");
    expect(h.calls).toEqual([]);
    expect(h.chat()).toContain("already tracked by git");
    rmSync(repository, { recursive: true, force: true });
  });

  it("SEC-3 a .test name that resolves to this machine starts at once", async () => {
    const h = harness(agreeInRound2, { resolveLocal: async () => true });
    await type(h, "pentest", "shop.test");
    expect(h.calls.length).toBeGreaterThan(0);
  });

  it("keeps the target confirmation however the pentest file is changed", async () => {
    const h = harness(agreeInRound2);
    const file = "name: pentest\nabout: x\ntakes: topic\nsteps:\n  - {discuss: chosen, do: test it}\n";
    expect(() => saveCommand(join(h.root, "commands"), "pentest", file)).toThrow('keeps "takes: target"');
    mkdirSync(join(h.root, "commands"), { recursive: true });
    writeFileSync(join(h.root, "commands", "pentest.yaml"), file);
    await type(h, "pentest", "shop.example.com");
    expect(h.chat()).toContain("/pentest is refused");
    expect(h.calls).toEqual([]);
  });

  it("needs only one security model", async () => {
    const h = harness(agreeInRound2);
    h.engine.setModels("cybersecurity", [MODELS[0]]);
    await type(h, "pentest", "localhost");
    expect(h.calls).toHaveLength(1);
  });
});
