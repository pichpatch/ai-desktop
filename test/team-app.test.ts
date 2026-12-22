// What a model taking over is told about the project's git state, in temporary folders.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { gitState, TeamApp } from "../src/main/team/app";
import { ROLES } from "../src/main/team/roles";

const dir = mkdtempSync(join(tmpdir(), "ai-desktop-git-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@localhost", ...args]);

describe("git state for a handoff", () => {
  it("is empty without git, and then has the branch, new files and changes", async () => {
    expect(await gitState(dir)).toBe("");
    git("init", "-q", "-b", "work");
    writeFileSync(join(dir, "a.txt"), "one\n");
    git("add", "a.txt");
    git("commit", "-qm", "first");
    writeFileSync(join(dir, "a.txt"), "two\n");
    writeFileSync(join(dir, "new.txt"), "new\n");
    const state = await gitState(dir);
    for (const part of ["Branch: work", "?? new.txt", " M a.txt", "+two", "Worktrees:"]) expect(state).toContain(part);
  });
});

describe("/discuss and commands (Issue #7)", () => {
  it("refuses a discussion while a command is not finished", async () => {
    const root = mkdtempSync(join(tmpdir(), "ai-desktop-discuss-"));
    const team = new TeamApp(join(root, "app"), () => {}, () => {}, join(root, "home"));
    team.pickFolder(root);
    team.createProject("Demo", "");
    // Brainstorm waits for you to choose its models, so nothing runs.
    await team.send("/brainstorm names");
    await team.send("/discuss which?");
    expect(team.view().open?.chat.map((e) => e.text).join("\n")).toContain("/brainstorm is not finished");
    team.shutdown();
    rmSync(root, { recursive: true, force: true });
  });
});

describe("accounts and settings in the app (Issue #8)", () => {
  const made: { team: TeamApp; root: string }[] = [];
  afterEach(() =>
    made.splice(0).forEach(({ team, root }) => {
      team.shutdown();
      rmSync(root, { recursive: true, force: true });
    }),
  );
  const KEY = "sk-test-0123456789abcdef";
  // Stands in for the Keychain: unreadable on disk, and no real one is touched.
  const vault = {
    isEncryptionAvailable: () => true,
    encryptString: (text: string) => Buffer.from([...Buffer.from(text)].map((b) => b ^ 0x5a)),
    decryptString: (data: Buffer) => Buffer.from([...data].map((b) => b ^ 0x5a)).toString(),
  };

  function make() {
    const root = mkdtempSync(join(tmpdir(), "ai-desktop-accounts-app-"));
    const home = join(root, "home");
    let ended = 0;
    const team = new TeamApp(join(root, "app"), () => {}, () => {}, home, vault, () => ended++);
    made.push({ team, root });
    return { root, home, team, ended: () => ended };
  }

  /** A stand-in CLI that prints what it was given, in the runner's own stream form. */
  function standIn(root: string) {
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    const script = [
      "#!/bin/sh",
      "cat >/dev/null",
      `printf '%s\\n' "$@" > ${join(root, "args")}`,
      // Only the key variables are written, never the rest of the environment.
      `printf '%s|%s|%s|%s' "$ANTHROPIC_API_KEY" "$CODEX_API_KEY" "$GEMINI_API_KEY" "$OPENCODE_API_KEY" > ${join(root, "keys")}`,
      `printf '{"type":"result","subtype":"success","result":"your key is %s"}\\n' "$ANTHROPIC_API_KEY"`,
    ].join("\n");
    writeFileSync(join(bin, "claude"), script);
    chmodSync(join(bin, "claude"), 0o755);
    return bin;
  }

  const run = async (team: TeamApp, root: string, choice: ModelChoice) => {
    (team as any).path = `${standIn(root)}:/usr/bin:/bin`;
    return (team as any).run({ role: "dev", choice, prompt: "hi", cwd: root, extraDirs: [] }, () => {}).result;
  };

  it("AC-05 gives an account run its one key, hides it in the reply, and gives a sign-in run none", async () => {
    const { root, team, ended } = make();
    expect(team.addAccount("work", "claude", KEY, "")).toBe("");
    const [account] = team.settings().accounts;
    const result = await run(team, root, { cli: "claude", model: "claude-opus-5-5", effort: "", account: account.id });
    expect(result.reply).toBe("your key is [key]");
    expect(readFileSync(join(root, "keys"), "utf8")).toBe(`${KEY}|||`);
    expect(readFileSync(join(root, "args"), "utf8")).not.toContain(KEY);
    await run(team, root, { cli: "claude", model: "claude-opus-5-5", effort: "" });
    expect(readFileSync(join(root, "keys"), "utf8")).toBe("|||");
    expect(ended()).toBe(2);
    // Nothing the window gets holds the key.
    expect(JSON.stringify([team.settings(), team.view()])).not.toContain(KEY);
  });

  it("AC-05 runs nothing for a missing or foreign account", async () => {
    const { root, team } = make();
    team.addAccount("g", "agy", KEY, "");
    const [account] = team.settings().accounts;
    for (const id of [account.id, "acc-00000000", "invalid"]) {
      const result = await run(team, root, { cli: "claude", model: "claude-opus-5-5", effort: "", account: id });
      expect(result.error).toMatch(/this model is /);
    }
    expect(existsSync(join(root, "keys"))).toBe(false);
  });

  it("renames, forks and deletes a feature", () => {
    const { root, team } = make();
    team.pickFolder(root);
    team.createProject("Demo", "");
    const feature = (n: number) => join(root, "app", "demo", `session-${n}`);
    const config = { roles: { dev: [{ cli: "codex", model: "gpt-6-luna", effort: "" }] }, sessions: { dev: { id: "abc", seen: 1 } }, members: ["qa"] };
    writeFileSync(join(feature(1), "config.yaml"), stringify(config));
    writeFileSync(join(feature(1), "conversation.yaml"), stringify([{ from: "you", text: "hello" }]));
    team.renameSession("demo", "session-1", "Login");
    expect(team.view().projects[0].titles).toEqual({ "session-1": "Login" });

    team.forkSession("demo", "session-1");
    expect(team.view().open).toMatchObject({ project: "demo", session: "session-2" });
    expect(team.view().projects[0].titles["session-2"]).toBe("Login (fork)");
    // The models, members and conversation come along; the AI sessions do not.
    const forked = parse(readFileSync(join(feature(2), "config.yaml"), "utf8"));
    expect(forked.roles.dev).toEqual(config.roles.dev);
    expect(forked.members).toEqual(["qa"]);
    expect(forked.sessions ?? {}).toEqual({});
    expect(team.view().open!.chat.map((entry) => entry.text)).toEqual(["hello"]);

    team.deleteSession("demo", "session-2");
    expect(team.view().open).toBeUndefined();
    expect(existsSync(feature(2))).toBe(false);
    expect(team.view().projects[0].sessions).toEqual(["session-1"]);
    expect(() => team.deleteSession("demo", "session-2")).toThrow("Unknown session");
    team.shutdown();
  });

  it("AC-06 starts a new feature with your default models and leaves the others", () => {
    const { root, team } = make();
    team.pickFolder(root);
    team.createProject("Demo", "");
    const models = () => team.view().open!.roles.find((r) => r.name === "dev")!.models.map((m) => m.model);
    const before = models();
    team.setDefaultModels("dev", [{ cli: "codex", model: "gpt-6-luna", effort: "" }]);
    expect(models()).toEqual(before);
    team.createSession("demo");
    expect(models()).toEqual(["gpt-6-luna"]);
    expect(team.view().open!.roles.find((r) => r.name === "qa")!.models.map((m) => m.model)).toEqual(["opencode-go/hy4-flash"]);
    const saved = parse(readFileSync(join(root, "app", "demo", "session-2", "config.yaml"), "utf8"));
    expect(saved.roles.dev).toEqual([{ cli: "codex", model: "gpt-6-luna", effort: "" }]);
    expect(() => team.setDefaultModels("dev", [{ cli: "sh", model: "x", effort: "" }])).toThrow("at least one model");
    // A new project's first feature gets them too.
    team.pickFolder(root);
    team.createProject("Second", "");
    expect(models()).toEqual(["gpt-6-luna"]);
  });

  it("IT-8.4 shows a hand-edited account id as unavailable", () => {
    const { root, team } = make();
    team.pickFolder(root);
    team.createProject("Demo", "");
    const file = join(root, "app", "demo", "session-1", "config.yaml");
    writeFileSync(file, stringify({ roles: { dev: [{ cli: "claude", model: "claude-opus-5-5", effort: "", account: "../x" }] } }));
    const dev = team.view().open!.roles.find((r) => r.name === "dev")!;
    expect(dev.models).toEqual([expect.objectContaining({ account: "invalid", problem: "missing its account", api: true })]);
    expect(dev.state).toBe("blocked");
  });

  it("AC-07 takes an unticked plugin out of the skill index at once", () => {
    const root = mkdtempSync(join(tmpdir(), "ai-desktop-plugins-"));
    const home = join(root, "home");
    const install = join(home, ".claude", "plugins", "cache", "design");
    mkdirSync(join(install, "skills", "draw"), { recursive: true });
    writeFileSync(join(install, "skills", "draw", "SKILL.md"), "---\nname: draw\ndescription: draws\n---\n");
    writeFileSync(join(home, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "design@m": [{ scope: "user", installPath: install }] } }));
    const skills = join(root, "source");
    for (const role of ROLES) {
      mkdirSync(join(skills, role), { recursive: true });
      writeFileSync(join(skills, role, "SKILL.md"), `# ${role}\n`);
    }
    mkdirSync(join(root, "app"), { recursive: true });
    writeFileSync(join(root, "app", "settings.yaml"), stringify({ skillsFolder: skills }));
    const team = new TeamApp(join(root, "app"), () => {}, () => {}, home);
    made.push({ team, root });
    const files = () => readdirSync(join(root, "app", "skills", "index"));
    expect(team.settings().plugins).toEqual([{ key: "design@m", name: "design", shown: true }]);
    expect(files()).toEqual(["design.md"]);
    team.setPluginShown("design@m", false);
    expect(files()).toEqual([]);
    expect(team.settings().plugins[0].shown).toBe(false);
    team.setPluginShown("design@m", true);
    expect(files()).toEqual(["design.md"]);
  });
});
