// Your own roles: saving them, using them like the built-in ones, and refreshing a role's skill.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { TeamApp } from "../src/main/team/app";
import { ownerTargets } from "../src/main/team/mentions";
import { allRoles, nameRoles, ROLES } from "../src/main/team/roles";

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
  made.push({ team, root });
  const prompts: string[] = [];
  (team as any).ready = async () => ({ ok: true, why: "" });
  (team as any).run = (spec: { prompt: string }) => {
    prompts.push(spec.prompt);
    return { result: Promise.resolve({ reply: "ok", sessionId: `s${prompts.length}` }), stop: () => {} };
  };
  team.pickFolder(root);
  team.createProject("Demo", "");
  const config = () => parse(readFileSync(join(app, "demo", "session-1", "config.yaml"), "utf8"));
  return { root, app, team, prompts, config };
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((done) => setTimeout(done, 10));
  expect(check()).toBe(true);
};
const answered = (team: TeamApp) => team.view().open!.chat.some((e) => e.from === "analyst");
const chat = (team: TeamApp) => team.view().open!.chat.map((e) => e.text).join("\n");

it("saves your roles and refuses names the app uses", () => {
  const { team } = make();
  for (const name of ["dev", "queue", "you", "Data", "a/b", "../x", "r2", ""]) expect(team.saveRole(name, "skill", false)).not.toBe("");
  expect(team.saveRole("analyst", "  ", false)).toBe("Write the role's skill.");
  expect(team.saveRole("analyst", "Analyse the data.", false)).toBe("");
  expect(team.saveRole("analyst", "again", false)).toContain("already");
  expect(team.saveRole("analyst", "Analyse it well.", true)).toBe("");
  expect(allRoles()).toEqual([...ROLES, "analyst"]);
  expect(team.settings().customRoles).toEqual([{ name: "analyst", skill: "Analyse it well." }]);
  expect(team.view().open!.roles.map((r) => r.name)).toContain("analyst");
  expect(ownerTargets("@analyst look")).toEqual({ roles: ["analyst"], unknown: [] });
});

it("runs your role with its skill, and Refresh skill starts a new session from the skill as it is now", async () => {
  const { team, prompts, config, root } = make();
  team.saveRole("analyst", "Analyse the data.", false);
  await team.send("@analyst look");
  await until(() => answered(team));
  expect(prompts[0]).toContain("Analyse the data.");
  expect(config().sessions.analyst.id).toBe("s1");

  team.saveRole("analyst", "Analyse with charts.", true);
  mkdirSync(join(root, ".AI", "analyst"), { recursive: true });
  writeFileSync(join(root, ".AI", "analyst", "context.md"), "The data is in data.csv.\n");
  team.act("refresh-skill", "analyst");
  await until(() => chat(team).includes("loaded its skill"));
  for (const part of ["Analyse with charts.", "The data is in data.csv.", "@analyst look"]) expect(prompts[1]).toContain(part);
  expect(config().sessions.analyst.id).toBe("s2");
});

it("removes a role with its sessions, and keeps its .AI files", async () => {
  const { team, config, app, root } = make();
  team.saveRole("analyst", "Analyse.", false);
  await team.send("@analyst look");
  await until(() => answered(team));
  mkdirSync(join(root, ".AI", "analyst"), { recursive: true });
  await until(() => !team.view().open!.running);
  expect(team.removeRole("analyst")).toBe("");
  expect(team.view().open!.roles.map((r) => r.name)).toEqual([...ROLES]);
  expect(config().sessions.analyst).toBeUndefined();
  expect(config().members).not.toContain("analyst");
  expect(existsSync(join(app, "roles", "analyst.md"))).toBe(false);
  expect(existsSync(join(root, ".AI", "analyst"))).toBe(true);
  expect(team.removeRole("dev")).not.toBe("");
});

it("keeps the window a model says, and works the percent out with it", async () => {
  const { team, app } = make();
  (team as any).run = () => ({ result: Promise.resolve({ reply: "ok", sessionId: "s", context: 100_000, window: 400_000 }), stop: () => {} });
  await team.send("hello");
  const dev = () => team.view().open!.roles.find((r) => r.name === "dev")!;
  await until(() => dev().session?.percent === 25 && !team.view().open!.running);
  expect(parse(readFileSync(join(app, "windows.yaml"), "utf8"))).toEqual({ "claude-sonnet-5-5": 400_000 });
});
