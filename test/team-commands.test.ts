// Command files, the reply endings a command reads, and the git and gh actions with a fake runner.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commandList, DEFAULTS, flatten, loadCommands, parseCommand, removeCommand, saveCommand } from "../src/main/team/commands";
import { needsOwner, numberOf, partsOf, verdictOf, yesOrNo } from "../src/main/team/endings";
import { hub } from "../src/main/team/github";

const temp = () => mkdtempSync(join(tmpdir(), "ai-desktop-commands-"));
const file = (steps: string, name = "mine") => `name: ${name}\nabout: test\nsteps:\n${steps}\n`;

describe("command files (AC-10, IT-06)", () => {
  it("reads the defaults, with review-issue's steps inside issue", () => {
    const { commands, refused } = loadCommands(temp());
    expect([...refused]).toEqual([]);
    expect([...commands.keys()]).toEqual(["issue", "review-issue", "implement", "review-pr", "brainstorm", "my-doc", "pentest"]);
    expect(flatten("implement", commands).map((s) => (s.kind === "role" ? s.roles[0] : s.kind))).toEqual([
      "dev", "design", "dev", "qa", "cybersecurity", "qa",
    ]);
    const steps = flatten("issue", commands);
    expect(steps.map((s) => (s.kind === "role" ? s.roles[0] : s.kind))).toEqual([
      "dev", "ask", "qa",
    ]);
    expect(steps.at(-1)).toMatchObject({ command: "review-issue", all: false, fresh: true, review: true, fixer: "dev", rounds: 3 });
    expect(Object.keys(DEFAULTS)).toEqual(["issue", "review-issue", "implement", "review-pr", "brainstorm", "my-doc", "pentest"]);
  });

  it.each([
    ["  - {role: tehc-lead, do: x}", 'line 4: unknown role "tehc-lead"'],
    ["  - {role: dev, do: x}\n  - {role: qa, do: y, shell: rm -rf /}", 'line 5: unknown key "shell"'],
    ["  - {role: dev, do: x, when: always}", "line 4: when must be one of"],
    ["  - {role: dev, do: x, review: true}", "line 4: a review step needs a fixer"],
    ["  - {role: dev, do: x, rounds: 4, review: true, fixer: dev}", "line 4: rounds must be 1, 2 or 3"],
    ["  - {role: dev, run: issue}", "line 4: a step has exactly one of"],
    ["  - {role: qa, fresh: true, do: x}", "fresh and include need a review"],
    ["  - {role: dev, do: x\n", "line "],
  ])("refuses %s with its line", (steps, message) => {
    expect(() => parseCommand(file(steps))).toThrow(message);
  });

  it("marks every step of a command with `branch: true` as branch work", () => {
    const { commands } = loadCommands(temp());
    const steps = flatten("my-doc", commands);
    expect(steps.map((s) => (s.kind === "role" ? s.roles.join(" ") : s.kind))).toEqual([
      "design", "dev", "cybersecurity", "qa", "design dev cybersecurity qa", "qa",
    ]);
    expect(steps.every((s) => s.branch)).toBe(true);
    expect(parseCommand(file("  - {role: dev, do: x}")).branch).toBeUndefined();
    expect(() => parseCommand("name: mine\nabout: a\nbranch: yes please\nsteps:\n  - {role: dev, do: x}")).toThrow("line 3: branch must be true or false");
  });

  it("refuses unknown top keys and a name that is not the file's", () => {
    expect(() => parseCommand("name: mine\nabout: a\nexec: ls\nsteps: []")).toThrow('line 3: unknown key "exec"');
    expect(() => parseCommand(file("  - {run: issue}"), "other")).toThrow('name must be "other"');
  });

  it("refuses a run cycle, a missing target and a chain deeper than 3, at load and at save", () => {
    const folder = temp();
    writeFileSync(join(folder, "a.yaml"), file("  - {run: b}", "a"));
    writeFileSync(join(folder, "b.yaml"), file("  - {run: a}", "b"));
    writeFileSync(join(folder, "gone.yaml"), file("  - {run: nothing}", "gone"));
    const { commands, refused } = loadCommands(folder);
    expect([...commands.keys()]).toEqual(["issue", "review-issue", "implement", "review-pr", "brainstorm", "my-doc", "pentest"]);
    expect(refused.get("a")).toMatch(/^line 4: /);
    expect(refused.get("gone")).toContain('there is no command "nothing"');

    const deep = temp();
    for (const [name, next] of [["d", "review-issue"], ["c", "d"], ["b", "c"]]) saveCommand(deep, name, file(`  - {run: ${next}}`, name));
    expect(() => saveCommand(deep, "a", file("  - {run: b}", "a"))).toThrow("more than 3 deep");
    expect(() => saveCommand(deep, "d", file("  - {run: b}", "d"))).toThrow("run again inside itself");
  });

  it("uses your file over a default, and drops a broken override instead of the default", () => {
    const folder = temp();
    saveCommand(folder, "review-issue", file("  - {role: design, do: look}", "review-issue"));
    expect(loadCommands(folder).commands.get("review-issue")!.steps).toMatchObject([{ roles: ["design"] }]);
    expect(readFileSync(join(folder, "review-issue.yaml"), "utf8")).toContain("design");
    writeFileSync(join(folder, "review-issue.yaml"), "name: review-issue\nsteps: 3");
    const { commands, refused } = loadCommands(folder);
    expect(commands.has("review-issue")).toBe(false);
    // issue runs review-issue and implement switches to issue, so neither can be used.
    expect([...commands.keys()]).toEqual(["review-pr", "brainstorm", "my-doc", "pentest"]);
    expect(refused.size).toBe(3);
  });
});

describe("the Commands screen (AC-26)", () => {
  it("lists defaults and yours, resets a default, and keeps a command another one runs", () => {
    const folder = temp();
    saveCommand(folder, "mine", file("  - {role: dev, do: x}"));
    saveCommand(folder, "both", file("  - {run: mine}", "both"));
    saveCommand(folder, "brainstorm", file("  - {role: dev, do: x}", "brainstorm"));
    const listed = () => Object.fromEntries(commandList(folder).map((c) => [c.name, `${c.builtin} ${c.custom}`]));
    expect(listed()).toMatchObject({ issue: "true false", brainstorm: "true true", mine: "false true" });
    expect(() => removeCommand(folder, "mine")).toThrow("/both runs /mine");
    removeCommand(folder, "brainstorm");
    removeCommand(folder, "both");
    removeCommand(folder, "mine");
    expect(listed()).toMatchObject({ brainstorm: "true false" });
    expect(Object.keys(listed())).toHaveLength(7);
  });
});

describe("reply endings", () => {
  it("reads the verdict, parts, owner and numbers, and nothing inside code", () => {
    const reply = "Part: Approach\nx\nPart: Acceptance criteria §2\ny\nVerdict: concerns";
    expect(verdictOf(reply)).toBe("concerns");
    expect(partsOf(reply)).toEqual(["Acceptance criteria", "Approach"]);
    expect(verdictOf("Example:\n```\nVerdict: accept\n```")).toBeUndefined();
    expect(verdictOf("Verdict: mostly fine")).toBeUndefined();
    expect(needsOwner("Needs owner: the price is yours to set")).toBe("the price is yours to set");
    expect(numberOf("Made it.\nIssue: #12", "Issue")).toBe(12);
    expect(numberOf("see Issue #12", "Issue")).toBeUndefined();
    expect([yesOrNo("It has a login.\nyes"), yesOrNo("No."), yesOrNo("hard to say")]).toEqual([true, false, undefined]);
  });
});

describe("git and gh (AC-15)", () => {
  const fake = (answers: Record<string, string | Error>) => {
    const calls: string[] = [];
    return {
      calls,
      hub: hub(async (program, args) => {
        const call = `${program} ${args.join(" ")}`;
        calls.push(call);
        const found = Object.entries(answers).find(([start]) => call.startsWith(start))?.[1];
        if (found instanceof Error) throw found;
        return found ?? "";
      }),
    };
  };

  it("names what is missing before a GitHub command", async () => {
    expect(await fake({ "git rev-parse --is": new Error("no") }).hub.missing("/p")).toContain("not a git repository");
    expect(await fake({ "git remote": "origin git@git.example.com:a/b.git" }).hub.missing("/p")).toContain("no GitHub remote");
    const remote = { "git remote": "origin https://github.com/a/b.git (fetch)" };
    expect(await fake({ ...remote, "gh auth": new Error("no") }).hub.missing("/p")).toContain("not signed in");
    expect(await fake(remote).hub.missing("/p")).toBe("");
  });

  it("starts a branch from the remote default, and refuses a branch name that reads as an option", async () => {
    const f = fake({ "gh repo view": JSON.stringify({ defaultBranchRef: { name: "main" } }), "git rev-parse --verify": new Error("no") });
    await f.hub.newBranch("/p", "/not/there", "ai-desktop/issue-3-ab");
    expect(f.calls).toContain("git worktree add --no-track -b ai-desktop/issue-3-ab /not/there origin/main");
    const bad = fake({ "gh pr view": JSON.stringify({ number: 1, headRefName: "--upload-pack=x", headRefOid: "a" }) });
    await expect(bad.hub.pr("/p", 1)).rejects.toThrow("unusual branch name");
    await expect(bad.hub.openBranch("/p", "/not/there", "a..b")).rejects.toThrow("unusual branch name");
  });

  it("finds an Issue by its run line and sets the label, removing draft", async () => {
    const list = JSON.stringify([{ number: 3, body: "text\nai-desktop-run: abc\n" }, { number: 4, body: "ai-desktop-run: abcd" }]);
    const view = JSON.stringify({ number: 3, labels: [{ name: "draft" }], body: "" });
    const f = fake({ "gh issue list": list, "gh issue view": view });
    expect(await f.hub.findIssue("/p", "abc")).toBe(3);
    await f.hub.setReady("/p", 3);
    expect(f.calls).toContain("gh issue edit 3 --add-label ready-to-implement");
    expect(f.calls).toContain("gh issue edit 3 --remove-label draft");
  });
});

describe("names the app uses itself (Issue #7)", () => {
  it("refuses a command file called discuss or decide", () => {
    for (const name of ["discuss", "decide"]) {
      expect(() => parseCommand(file("  - role: dev\n    do: x", name))).toThrow("built into the app");
    }
  });
});
