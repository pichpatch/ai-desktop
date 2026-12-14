// Project files, role files and the process runner, all in temporary folders.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runCli, stopAllRuns } from "../src/main/team/runner";
import { ROLES } from "../src/main/team/roles";
import { buildSkills } from "../src/main/team/skills";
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
    write(`${role}/SKILL.md`, `---\nname: ${role}\n---\n\n# Skill of ${role}\n\nLoad [contract](../shared/contract/SKILL.md).\n`);
  }
  write("dev/SKILL.md", "# Dev\n\nLoad [contract](../shared/contract/SKILL.md). Ask [Junior](../junior-dev/SKILL.md) and " +
    "[security](../cybersecurity/SKILL.md). See [docs](https://example.test/x).\n");
  write("devops/SKILL.md", "# Devops\n\nRun [health](health.py).\n");
  write("devops/health.py", "print()\n");
  write("compact/SKILL.md", "# Compact\nKeep decisions.");
  write("workflows/my-issue/SKILL.md", "CLI ONLY CONTENT");
  write("shared/nested/SKILL.md", "Nested shared rules");
  write("shared/contract/SKILL.md", "# Contract\n\nSHARED RULES. [nested](../nested/SKILL.md). [CLI](../../workflows/my-issue/SKILL.md). More in [brainstorm](brainstorm.md).\n");
  return source;
}

describe("role files (AC-30)", () => {
  const out = join(root, "built");
  buildSkills(fakeSkills(), out);
  const role = (name: string) => readFileSync(join(out, `${name}.md`), "utf8");

  it("builds one file for each of the 16 roles and none for pentest", () => {
    const files = readdirSync(out).filter((f) => f.endsWith(".md")).sort();
    expect(role("compact")).toContain("Keep decisions.");
    expect(role("pm")).toContain("Nested shared rules");
    expect(role("pm")).not.toContain("CLI ONLY CONTENT");
    expect(files).toEqual([...ROLES, "compact"].map((r) => `${r}.md`).sort());
  });

  it("points every role to the skill index and lets it read a listed skill (Issue #7)", () => {
    for (const name of ROLES) {
      expect(role(name)).toContain(`Other installed skills are listed in ${join(out, "index.md")}`);
      expect(role(name)).not.toContain("Do not load skills");
    }
  });

  it("holds the skill and its shared skills, with role links as role names", () => {
    const dev = role("dev");
    expect(dev).toContain("SHARED RULES");
    expect(dev).toContain("`junior-dev`");
    expect(dev).toContain("`cybersecurity`");
    expect(dev).toContain("https://example.test/x");
    expect(dev).not.toMatch(/SKILL\.md|\]\(\.\./);
    expect(role("pm")).not.toContain("name: pm");
  });

  it("keeps cybersecurity separate and copies the devops files", () => {
    expect(role("code-reviewer")).not.toContain("# Skill of cybersecurity");
    expect(readFileSync(join(out, "devops", "health.py"), "utf8")).toBe("print()\n");
    expect(role("devops")).toContain(join(out, "devops", "health.py"));
  });

  it("AC-30 ends each file with the app section that names every reply ending and overrides the skill", () => {
    for (const name of ROLES) {
      const text = role(name);
      const section = text.slice(text.lastIndexOf("## AI Desktop"));
      expect(section).toContain("overrides");
      for (const ending of ["@role:", "Verdict:", "Part:", "Needs owner:", "Issue: #N", "PR: #N"]) expect(section).toContain(ending);
    }
  });

  it("says which folder is wrong", () => {
    expect(() => buildSkills(join(root, "nowhere"), out)).toThrow(/nowhere/);
  });
});

/** An executable shell script that stands in for a CLI. */
function standIn(name: string, script: string): string {
  const file = join(root, name);
  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  chmodSync(file, 0o755);
  return file;
}

const spec = (cli: AgentCli) => ({ role: "dev", choice: { cli, model: "m", effort: "" }, prompt: "hi", cwd: root, extraDirs: [] });
const env = { PATH: "/usr/bin:/bin" };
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

  it("kills what ignores the polite signal once the run has stopped", async () => {
    const pidFile = join(root, "stubborn.pid");
    const binary = standIn("stubborn", `sh -c 'trap "" TERM; sleep 30' >/dev/null 2>&1 & echo $! > ${pidFile}; wait`);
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
