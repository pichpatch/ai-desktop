// Project files, role files and the process runner, all in temporary folders.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { canLinkFiles, standIn as program, WINDOWS } from "./stand-in";
import { runCli, stopAllRuns } from "../src/main/team/runner";
import { ROLES } from "../src/main/team/roles";
import { buildSkills, readRole } from "../src/main/team/skills";
import { Store } from "../src/main/team/store";

const root = mkdtempSync(join(tmpdir(), "ai-desktop-files-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("project files", () => {
  const store = new Store(join(root, "app"));

  it("makes safe, unique folder names that only you can read", () => {
    const first = store.createProject("My App/../x", "", root);
    const second = store.createProject("My App/../x", "", root);
    expect(first).toBe("my-app-x");
    expect(second).toBe("my-app-x-2");
    expect(store.createProject("ทดสอบ", "", root)).toBe("project");
    expect(store.createProject("skills", "", root)).toBe("skills-2");
    if (WINDOWS) return; // no such modes there
    expect(statSync(join(root, "app", first)).mode & 0o777).toBe(0o700);
    expect(statSync(join(root, "app", first, "project.yaml")).mode & 0o777).toBe(0o600);
  });

  it("lists projects with their sessions and refuses names outside them", () => {
    const id = store.createProject("Listed", "the brief", root);
    expect(store.createSession(id)).toBe("session-1");
    expect(store.createSession(id)).toBe("session-2");
    const listed = store.projects().find((p) => p.id === id)!;
    expect(listed).toMatchObject({ name: "Listed", brief: "the brief", directory: root, sessions: ["session-1", "session-2"] });
    expect(() => store.sessionDir("..", "session-1")).toThrow();
    expect(() => store.sessionDir(id, "../..")).toThrow();
    expect(() => store.sessionDir(id, "session-9")).toThrow();
  });

  it("names and deletes a feature, and numbers the next one after the highest left", () => {
    const id = store.createProject("Named", "", root);
    store.createSession(id);
    store.createSession(id);
    store.renameSession(id, "session-2", "  Login   page ");
    expect(store.projects().find((p) => p.id === id)!.titles).toEqual({ "session-2": "Login page" });
    store.renameSession(id, "session-2", "");
    expect(store.projects().find((p) => p.id === id)!.titles).toEqual({});
    store.deleteSession(id, "session-1");
    expect(store.projects().find((p) => p.id === id)!.sessions).toEqual(["session-2"]);
    expect(store.createSession(id)).toBe("session-3");
    expect(() => store.deleteSession(id, "../..")).toThrow("Unknown session");
    expect(() => store.renameSession(id, "session-9", "x")).toThrow("Unknown session");
  });

  it("does not overwrite a file it cannot read", () => {
    const file = join(root, "broken.yaml");
    writeFileSync(file, "a: [");
    expect(() => store.read(file, {})).toThrow(/broken\.yaml/);
    expect(store.read(join(root, "missing.yaml"), 7)).toBe(7);
  });
});

/** A small dev-team skills folder with one SKILL.md per role. */
function fakeSkills(): string {
  const source = join(root, "source");
  const write = (path: string, text: string) => {
    mkdirSync(join(source, path, ".."), { recursive: true });
    writeFileSync(join(source, path), text);
  };
  for (const role of [...ROLES, "pentest"]) {
    write(`${role}/SKILL.md`, `---\nname: ${role}\n---\n\n# Skill of ${role}\n\nRULES OF ${role}.\n`);
  }
  write("dev/SKILL.md", "---\nname: dev\n---\n\n# Dev\n\nAsk [QA](../qa/SKILL.md) and [security](../cybersecurity/SKILL.md). " +
    "See [docs](https://example.test/x) and [notes](notes.md).\n");
  write("other/SKILL.md", "NOT A ROLE");
  return source;
}

describe("role files (AC-30)", () => {
  const out = join(root, "built");
  /** Builds the four roles from a skills folder, as the app does from its copies. */
  const build = (source: string, to: string, own: { name: string; skill: string; docs: string }[] = []) =>
    buildSkills(source, to, [...ROLES.map((name) => ({ name, ...readRole(source, name)! })), ...own]);
  build(fakeSkills(), out);
  const role = (name: string) => readFileSync(join(out, `${name}.md`), "utf8");

  it("builds one file for each of the four roles and none for pentest or another folder", () => {
    const files = () => readdirSync(out).filter((f) => f.endsWith(".md")).sort();
    expect([...ROLES]).toEqual(["dev", "design", "qa", "cybersecurity"]);
    expect(files()).toEqual(ROLES.map((r) => `${r}.md`).sort());
  });

  it("gives each role its own document rules in place of the skill's pointer to them", () => {
    const source = fakeSkills();
    writeFileSync(join(source, "qa", "SKILL.md"), "# QA\n\n## Documents\n\nSee [docs.md](docs.md).\n\n## Test\n\nRULES.\n");
    writeFileSync(join(source, "qa", "docs.md"), "# Documents\n\nQA FILES.\n");
    expect(readRole(source, "qa")).toEqual({ skill: "# QA\n\n## Test\n\nRULES.", docs: "# Documents\n\nQA FILES." });
    const built = join(root, "built-docs");
    build(source, built, [{ name: "analyst", skill: "Analyse.", docs: "REPORTS." }]);
    expect(readFileSync(join(built, "qa.md"), "utf8")).toContain("QA FILES.");
    expect(readFileSync(join(built, "dev.md"), "utf8")).not.toContain("QA FILES.");
    expect(readFileSync(join(built, "analyst.md"), "utf8")).toContain("Analyse.\n\nREPORTS.");
  });

  it("sends the other rule files of a role's folder after its skill, under their names", () => {
    const source = fakeSkills();
    writeFileSync(join(source, "qa", "SKILL.md"), "# QA\n\nSign in as the [test users](test-users.md).\n");
    writeFileSync(join(source, "qa", "test-users.md"), "# Test users\n\nUSERS.\n");
    writeFileSync(join(source, "qa", "conventions.md"), "# Conventions\n\nRULES.\n");
    if (canLinkFiles(root)) symlinkSync(join(source, "other", "SKILL.md"), join(source, "qa", "linked.md"));
    expect(readRole(source, "qa")!.skill).toBe(
      "# QA\n\nSign in as the test users.\n\n## File: conventions.md\n\n# Conventions\n\nRULES.\n\n## File: test-users.md\n\n# Test users\n\nUSERS.",
    );
  });

  it("keeps a compaction skill when the folder has one, and drops it when it is gone", () => {
    const source = fakeSkills();
    mkdirSync(join(source, "compact"));
    writeFileSync(join(source, "compact", "SKILL.md"), "# Compact\nKeep decisions.");
    const built = join(root, "built-compact");
    build(source, built);
    expect(readFileSync(join(built, "compact.md"), "utf8")).toContain("Keep decisions.");
    rmSync(join(source, "compact"), { recursive: true });
    build(source, built);
    expect(readdirSync(built)).not.toContain("compact.md");
  });

  it("points every role to the skill index and lets it read a listed skill (Issue #7)", () => {
    for (const name of ROLES) {
      expect(role(name)).toContain(`Other installed skills are listed in ${join(out, "index.md")}`);
      expect(role(name)).not.toContain("Do not load skills");
    }
  });

  it("holds the role's own skill only, with role links as role names", () => {
    const dev = role("dev");
    expect(dev).toContain("`qa`");
    expect(dev).toContain("`cybersecurity`");
    expect(dev).toContain("https://example.test/x");
    expect(dev).toContain("and notes.");
    expect(dev).not.toMatch(/SKILL\.md|\]\(\.\.|notes\.md/);
    expect(dev).not.toContain("name: dev");
    expect(dev).not.toContain("RULES OF");
    expect(role("qa")).toContain("RULES OF qa.");
    expect(role("qa")).not.toContain("RULES OF cybersecurity");
  });

  it("tells each role it may give work to the other three, and how a question differs", () => {
    expect(role("qa")).toContain("You may ask: dev, design, cybersecurity.");
    expect(role("dev")).toContain("You may ask: design, qa, cybersecurity.");
    expect(role("dev")).toContain("it changes nothing");
    expect(role("dev")).toContain("Only qa pushes a new branch and opens its PR, ready for review");
  });

  it("AC-30 ends each file with the app section that names every reply ending and overrides the skill", () => {
    for (const name of ROLES) {
      const text = role(name);
      const section = text.slice(text.lastIndexOf("## AI Desktop"));
      expect(section).toContain("overrides");
      for (const ending of ["@role:", "Verdict:", "Part:", "Needs owner:", "Issue: #N", "PR: #N"]) expect(section).toContain(ending);
    }
  });

  it("has no role where the folder has none", () => {
    expect(readRole(join(root, "nowhere"), "dev")).toBeUndefined();
  });
});

/** An executable shell script that stands in for a CLI. */
const standIn = (name: string, script: string) => program(root, name, script);

const spec = (cli: AgentCli) => ({ role: "dev", choice: { cli, model: "m", effort: "" }, prompt: "hi", cwd: root, extraDirs: [] });
const env = { PATH: WINDOWS ? process.env.PATH : "/usr/bin:/bin" };
const line = (value: unknown) => `echo '${JSON.stringify(value)}'`;

describe("runner", () => {
  it("gives back the reply, the session id and the progress", async () => {
    const binary = standIn(
      "claude",
      [
        "cat >/dev/null",
        line({ type: "system", subtype: "init", session_id: "s1" }),
        line({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "ls" } }] } }),
        "echo not json",
        line({ type: "result", subtype: "success", result: "done" }),
      ].join("\n"),
    );
    const seen: unknown[] = [];
    const result = await runCli(binary, spec("claude"), env, (u) => seen.push(u)).result;
    expect(result).toEqual({ reply: "done", sessionId: "s1" });
    expect(seen).toContainEqual({ command: "ls" });
  });

  it("counts a compaction without a reply as done, and reads the context size", async () => {
    const compacted = standIn(
      "compact",
      [
        "cat >/dev/null",
        line({ type: "system", subtype: "init", session_id: "s1" }),
        line({ type: "system", subtype: "compact_boundary", session_id: "s1", compact_metadata: { trigger: "manual", pre_tokens: 900, post_tokens: 100 } }),
        line({ type: "result", subtype: "success", is_error: false, result: "" }),
      ].join("\n"),
    );
    expect(await runCli(compacted, spec("claude"), env, () => {}).result).toEqual({ reply: "", compacted: { pre: 900, post: 100 }, sessionId: "s1" });
    const sized = standIn(
      "sized",
      [
        "cat >/dev/null",
        line({ type: "assistant", message: { usage: { input_tokens: 5, cache_creation_input_tokens: 10, cache_read_input_tokens: 85 }, content: [{ type: "text", text: "hi" }] } }),
        line({ type: "result", subtype: "success", result: "hi" }),
      ].join("\n"),
    );
    expect(await runCli(sized, spec("claude"), env, () => {}).result).toMatchObject({ reply: "hi", context: 100 });
  });

  it("is a failure when the program ends without a final reply, and a limit when it says so", async () => {
    const quiet = standIn("quiet", `${line({ type: "text", part: { text: "half" } })}; exit 2`);
    expect(await runCli(quiet, spec("opencode"), env, () => {}).result).toMatchObject({ error: expect.stringContaining("2") });
    const limited = standIn("limited", "echo 'Error: usage limit reached' >&2; exit 1");
    expect(await runCli(limited, spec("codex"), env, () => {}).result).toMatchObject({ limit: {} });
    expect(await runCli(join(root, "absent"), spec("codex"), env, () => {}).result).toMatchObject({ error: expect.any(String) });
  });

  it("takes opencode's last text when it ends well", async () => {
    const binary = standIn("opencode", `${line({ type: "text", sessionID: "o", part: { text: "answer" } })}`);
    expect(await runCli(binary, spec("opencode"), env, () => {}).result).toEqual({ reply: "answer", sessionId: "o" });
  });

  it("tells the program the folder it works in, whatever folder the app was started from", async () => {
    const work = join(root, "work");
    mkdirSync(work);
    // Node itself, whose first argument for this CLI is "run": a shell would correct PWD.
    writeFileSync(join(work, "run.js"), 'console.log(JSON.stringify({ type: "text", part: { text: process.env.PWD } }));');
    const result = await runCli(process.execPath, { ...spec("opencode"), cwd: work }, { ...env, PWD: root }, () => {}).result;
    expect(result.reply).toBe(work);
  });

  it("kills what ignores the polite signal once the run has stopped", async () => {
    const pidFile = join(root, "stubborn.pid");
    // On Windows a real program: the own tools of Git's shell are outside the process tree.
    const child = `'${process.execPath}' -e 'require("fs").writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 30000)' '${pidFile}'`;
    const binary = standIn("stubborn", WINDOWS ? `${child} & wait` : `sh -c 'trap "" TERM; sleep 30' >/dev/null 2>&1 & echo $! > ${pidFile}; wait`);
    const handle = runCli(binary, spec("codex"), env, () => {});
    // A loaded machine can take seconds to start the stand-in.
    await expect.poll(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim(), { timeout: 10_000 }).toBeTruthy();
    handle.stop("stop");
    await handle.result;
    const pid = Number(readFileSync(pidFile, "utf8"));
    const alive = () => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    await expect.poll(alive, { timeout: 5_000 }).toBe(false);
  }, 20_000);

  it("stops a run and everything it started, also on quit", async () => {
    const binary = standIn("slow", "sleep 30 & wait");
    const first = runCli(binary, spec("codex"), env, () => {});
    first.stop("switch");
    expect(await first.result).toEqual({ stopped: "switch" });
    const second = runCli(binary, spec("codex"), env, () => {});
    stopAllRuns();
    expect(await second.result).toEqual({ stopped: "quit" });
  });
});
