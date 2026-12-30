// Your own roles: saving them, using them like the built-in ones, and refreshing a role's skill.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { TeamApp } from "../src/main/team/app";
import type { Viewer } from "../src/main/team/viewer";
import { DEFAULTS } from "../src/main/team/commands";
import { readContext } from "../src/main/team/context";
import { ownerTargets } from "../src/main/team/mentions";
import { allRoles, nameRoles, ROLES } from "../src/main/team/roles";

let me: Viewer;
const made: { team: TeamApp; root: string }[] = [];
afterEach(() => {
  made.splice(0).forEach(({ team, root }) => {
    team.shutdown();
    rmSync(root, { recursive: true, force: true });
  });
  nameRoles(() => []);
});

/** An app with a skills folder, one feature, and stand-in CLIs that answer "ok" at once. */
function make() {
  const root = mkdtempSync(join(tmpdir(), "aid-roles-"));
  const app = join(root, "app");
  const skills = join(root, "skills");
  for (const role of ROLES) {
    mkdirSync(join(skills, role), { recursive: true });
    writeFileSync(join(skills, role, "SKILL.md"), `# ${role}\n`);
  }
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, "settings.yaml"), stringify({ skillsFolder: skills }));
  const team = new TeamApp(app, () => {}, () => {}, join(root, "home"));
  me = team.join();
  made.push({ team, root });
  team.everyone = false;
  const prompts: string[] = [];
  (team as any).ready = async () => ({ ok: true, why: "" });
  (team as any).run = (spec: { prompt: string }) => {
    prompts.push(spec.prompt);
    return { result: Promise.resolve({ reply: "ok", sessionId: `s${prompts.length}` }), stop: () => {} };
  };
  team.pickFolder(me, root);
  team.createProject(me, "Demo", "");
  const config = () => parse(readFileSync(join(app, "demo", "session-1", "config.yaml"), "utf8"));
  return { root, app, team, prompts, config };
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((done) => setTimeout(done, 10));
  expect(check()).toBe(true);
};
const answered = (team: TeamApp) => team.view(me).open!.chat.some((e) => e.from === "analyst");
const chat = (team: TeamApp) => team.view(me).open!.chat.map((e) => e.text).join("\n");

it("saves your roles and refuses names the app uses", () => {
  const { team } = make();
  for (const name of ["dev", "queue", "you", "Data", "a/b", "../x", "r2", ""]) expect(team.saveRole(name, "skill", "", "")).not.toBe("");
  expect(team.saveRole("analyst", "  ", "", "")).toBe("Write the role's skill.");
  expect(team.saveRole("analyst", "Analyse the data.", "", "")).toBe("");
  expect(team.saveRole("analyst", "again", "", "")).toContain("already");
  expect(team.saveRole("analyst", "Analyse it well.", "", "analyst")).toBe("");
  expect(allRoles()).toEqual([...ROLES, "analyst"]);
  expect(team.settings().roleTexts.filter((r) => !r.builtIn)).toEqual([{ name: "analyst", skill: "Analyse it well.", docs: "", builtIn: false }]);
  expect(team.view(me).open!.roles.map((r) => r.name)).toContain("analyst");
  expect(ownerTargets("@analyst look")).toEqual({ roles: ["analyst"], unknown: [] });
});

it("runs your role with its skill, and Refresh skill starts a new session from the skill as it is now", async () => {
  const { team, prompts, config, root } = make();
  team.saveRole("analyst", "Analyse the data.", "", "");
  await team.send(me, "@analyst look");
  await until(() => answered(team));
  expect(prompts[0]).toContain("Analyse the data.");
  expect(config().sessions.analyst.id).toBe("s1");

  team.saveRole("analyst", "Analyse with charts.", "", "analyst");
  mkdirSync(join(root, ".AI", "analyst"), { recursive: true });
  writeFileSync(join(root, ".AI", "analyst", "context.md"), "The data is in data.csv.\n");
  team.act(me, "refresh-skill", "analyst");
  await until(() => chat(team).includes("loaded its skill"));
  for (const part of ["Analyse with charts.", "The data is in data.csv.", "@analyst look"]) expect(prompts[1]).toContain(part);
  expect(config().sessions.analyst.id).toBe("s2");
});

it("removes a role with its sessions, and keeps its .AI files", async () => {
  const { team, config, app, root } = make();
  team.saveRole("analyst", "Analyse.", "", "");
  await team.send(me, "@analyst look");
  await until(() => answered(team));
  mkdirSync(join(root, ".AI", "analyst"), { recursive: true });
  await until(() => !team.view(me).open!.running.length);
  expect(team.removeRole("analyst")).toBe("");
  expect(team.view(me).open!.roles.map((r) => r.name)).toEqual([...ROLES]);
  expect(config().sessions.analyst).toBeUndefined();
  expect(config().members).not.toContain("analyst");
  expect(existsSync(join(app, "roles", "analyst.md"))).toBe(false);
  expect(existsSync(join(root, ".AI", "analyst"))).toBe(true);
  expect(team.removeRole("dev")).not.toBe("");
});

it("keeps the window a model says, and works the percent out with it", async () => {
  const { team, app } = make();
  (team as any).run = () => ({ result: Promise.resolve({ reply: "ok", sessionId: "s", context: 100_000, window: 400_000 }), stop: () => {} });
  await team.send(me, "@dev hello");
  const dev = () => team.view(me).open!.roles.find((r) => r.name === "dev")!;
  await until(() => dev().session?.percent === 25 && !team.view(me).open!.running.length);
  expect(parse(readFileSync(join(app, "windows.yaml"), "utf8"))).toEqual({ "claude-sonnet-5-5": 400_000 });
});

it("keeps its own copy of a built-in role, until Sync replaces the ones you chose", () => {
  const { team, root } = make();
  const skillOf = (name: string) => team.settings().roleTexts.find((r) => r.name === name)!.skill;
  writeFileSync(join(root, "skills", "qa", "SKILL.md"), "# qa\nNEW QA\n");
  writeFileSync(join(root, "skills", "dev", "SKILL.md"), "# dev\nNEW DEV\n");
  expect(team.saveRole("design", "My design.", "", "design")).toBe("");
  expect(team.saveRole("sketch", "My design.", "", "design")).toBe("A built-in role keeps its name.");
  expect(skillOf("qa")).toBe("# qa");
  expect(team.syncChanges().map((c) => c.role)).toEqual(["dev", "design", "qa"]);
  team.sync(["qa", "analyst"]);
  expect(skillOf("qa")).toBe("# qa\nNEW QA");
  expect(skillOf("dev")).toBe("# dev");
  expect(skillOf("design")).toBe("My design.");
});

it("takes the commands of the skills folder with Sync: a changed one, a new one, and none that is refused", () => {
  const { team, root, app } = make();
  const put = (name: string, text: string) => {
    mkdirSync(join(root, "skills", name), { recursive: true });
    writeFileSync(join(root, "skills", name, "command.yaml"), text);
  };
  const text = (name: string) => team.commandFiles().find((c) => c.name === name)?.text;
  put("pentest", text("pentest")!);
  put("brainstorm", "name: brainstorm\nabout: Mine\ntakes: topic\nsteps:\n  - {discuss: chosen, do: talk}\n");
  put("tidy", "name: tidy\nabout: Tidy up\nsteps:\n  - {role: dev, do: tidy}\n");
  put("broken", "name: broken\nabout: x\nsteps:\n  - {role: nobody, do: x}\n");
  const commands = () => team.syncChanges().map((c) => c.role).filter((name) => name.startsWith("/"));
  // The one that already matches the app's is not offered.
  expect(commands()).toEqual(["/brainstorm", "/broken", "/tidy"]);
  expect(() => team.sync(["/brainstorm", "/tidy", "/broken"])).toThrow('/broken was not taken: line 4: unknown role "nobody"');
  expect(text("brainstorm")).toContain("about: Mine");
  expect(text("tidy")).toContain("Tidy up");
  expect(commands()).toEqual(["/broken"]);
  // Back to the app's default: your file goes, so it is not a custom command any more.
  put("brainstorm", DEFAULTS.brainstorm);
  team.sync(["/brainstorm"]);
  expect(existsSync(join(app, "commands", "brainstorm.yaml"))).toBe(false);
});

it("renames your role with its memory and documents folder, which keeps its name", async () => {
  const { team, config, app, root } = make();
  team.saveRole("analyst", "Analyse.", "REPORTS.", "");
  await team.send(me, "@analyst look");
  await until(() => answered(team) && !team.view(me).open!.running.length);
  mkdirSync(join(root, "docs", "data"), { recursive: true });
  mkdirSync(join(root, ".AI", "analyst"), { recursive: true });
  writeFileSync(join(root, ".AI", "analyst", "context.md"), "kept");
  expect(team.setDocsFolder("demo", "analyst", join(root, "docs", "data"))).toBe("");
  expect(team.saveRole("data-lead", "Analyse.", "REPORTS.", "analyst")).toBe("");
  expect(allRoles()).toEqual([...ROLES, "data-lead"]);
  expect(team.view(me).open!.roles.find((r) => r.name === "data-lead")!.docs).toBe("docs/data");
  expect(readFileSync(join(root, ".AI", "data-lead", "context.md"), "utf8")).toBe("kept");
  expect(config().members).toContain("data-lead");
  expect(Object.keys(config().sessions)).not.toContain("analyst");
  expect(existsSync(join(app, "roles", "analyst.md"))).toBe(false);
});

it("asks for a role's documents folder before its first run, and tells it every role's folder", async () => {
  const { team, prompts, root } = make();
  mkdirSync(join(root, "docs", "tech"), { recursive: true });
  mkdirSync(join(root, "docs", "qa"), { recursive: true });
  expect(team.setDocsFolder("demo", "qa", join(root, "docs", "qa"))).toBe("");
  const asked: string[] = [];
  let answer: string | undefined;
  (team as any).chooseFolder = async (title: string) => {
    asked.push(title);
    return answer;
  };
  // The feature that is open was made before there was a way to ask.
  team.createSession(me, "demo");
  await team.send(me, "@dev hello");
  await until(() => !!team.view(me).open!.waiting);
  expect(team.view(me).open!.waiting!.text).toContain("no documents folder");
  expect(prompts).toEqual([]);
  answer = join(root, "docs", "tech");
  team.act(me, "retry");
  await until(() => prompts.length === 1 && !team.view(me).open!.running.length);
  expect(asked).toHaveLength(2);
  expect(asked[0]).toBe("Choose the documents folder of dev in Demo");
  expect(prompts[0]).toContain("Your documents folder: `docs/tech/`.");
  expect(prompts[0]).toContain("qa `docs/qa/`");
  // A session that goes on is told the folders as they are now.
  mkdirSync(join(root, "docs", "new"), { recursive: true });
  team.setDocsFolder("demo", "dev", join(root, "docs", "new"));
  await team.send(me, "@dev again");
  await until(() => prompts.length === 2);
  expect(prompts[1]).toContain("Your documents folder: `docs/new/`.");
});

it("does not turn files that came with the repository into a renamed role's memory", () => {
  const { team, root } = make();
  team.saveRole("analyst", "Analyse.", "", "");
  const old = join(root, ".AI", "analyst");
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, "context.md"), "planted");
  execFileSync("git", ["-C", root, "init", "-q"]);
  execFileSync("git", ["-C", root, "add", ".AI"]);
  writeFileSync(join(old, "mine.md"), "written here");
  expect(team.saveRole("lead", "Analyse.", "", "analyst")).toBe("");
  expect(readContext(root, "lead")).toBe("### mine.md\n\nwritten here");
  expect(existsSync(join(old, "context.md"))).toBe(true);
});

it("leaves a role folder that is a repository of its own where it is", () => {
  const { team, root } = make();
  team.saveRole("analyst", "Analyse.", "", "");
  const old = join(root, ".AI", "analyst");
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, "context.md"), "planted");
  const git = (...args: string[]) => execFileSync("git", ["-C", old, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdio: "ignore" });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "planted");
  // As a submodule has it: `.git` is a file that points at the repository.
  renameSync(join(old, ".git"), join(root, "module"));
  writeFileSync(join(old, ".git"), `gitdir: ${join(root, "module")}\n`);
  expect(team.saveRole("lead", "Analyse.", "", "analyst")).toBe("");
  expect(existsSync(join(old, ".git"))).toBe(true);
  expect(readContext(root, "analyst")).toBe("");
  expect(readContext(root, "lead")).toBe("");
});

it("ends a role's sessions when a skill is given to it or taken away", async () => {
  const { team, config } = make();
  (team.catalog as any).apply = () => {};
  await team.send(me, "@dev hello");
  await until(() => !team.view(me).open!.running.length && !!config().sessions.dev);
  team.applySkill("any/skill", "dev", "any", true);
  expect(config().sessions.dev).toBeUndefined();
});

it("takes a skill deleted outside the app from its roles when the index is next read", async () => {
  const { team, config } = make();
  const catalog = team.catalog as any;
  let bound = true;
  catalog.orphans = () => (bound ? ["any/skill"] : []);
  catalog.rolesOf = () => ["dev"];
  catalog.unbind = () => (bound = false);
  catalog.list = async () => ({ skills: [], why: "" });
  await team.send(me, "@dev hello");
  await until(() => !team.view(me).open!.running.length && !!config().sessions.dev);
  await team.listSkills(false);
  expect(bound).toBe(false);
  expect(config().sessions.dev).toBeUndefined();
});

it("asks before making a role's folder, and makes it on yes", async () => {
  const { team, prompts, root } = make();
  const asked: string[] = [];
  let answer: "create" | "cancel" = "cancel";
  (team as any).chooseFolder = async () => undefined;
  (team as any).askCreate = async (message: string, folder: string) => {
    asked.push(`${message} ${folder}`);
    return answer;
  };
  team.createSession(me, "demo");
  await team.send(me, "@dev hello");
  await until(() => !!team.view(me).open!.waiting);
  expect(prompts).toEqual([]);
  expect(existsSync(join(root, "docs", "dev"))).toBe(false);
  answer = "create";
  team.act(me, "retry");
  await until(() => prompts.length === 1 && !team.view(me).open!.running.length);
  expect(asked[0]).toBe("dev needs a folder for its documents in Demo. docs/dev");
  expect(existsSync(join(root, "docs", "dev"))).toBe(true);
  expect(prompts[0]).toContain("Your documents folder: `docs/dev/`.");
});

it("saves a role's sub-agents, gives them to its runs, and keeps them through a rename", async () => {
  const { team, prompts } = make();
  const helper = { name: "digger", when: "Dig into the data", prompt: "You dig." };
  expect(team.settings().subAgents.dev.map((a) => a.name)).toEqual(["poc", "feature", "logic"]);
  team.saveRole("analyst", "Analyse.", "", "");
  expect(team.setSubAgents("analyst", [{ ...helper, name: "No" }])).not.toBe("");
  expect(team.setSubAgents("nobody", [helper])).not.toBe("");
  expect(team.setSubAgents("analyst", [helper])).toBe("");
  await team.send(me, "@analyst look");
  await until(() => prompts.length === 1);
  expect(prompts[0]).toContain("`digger`: Dig into the data");
  await until(() => !team.view(me).open!.running.length);
  team.saveRole("data-analyst", "Analyse.", "", "analyst");
  expect(team.settings().subAgents["data-analyst"]).toEqual([helper]);
  team.removeRole("data-analyst");
  team.saveRole("data-analyst", "Analyse.", "", "");
  expect(team.settings().subAgents["data-analyst"]).toEqual([]);
});
