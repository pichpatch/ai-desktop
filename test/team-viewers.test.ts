// Two people, or a window and a phone, looking at the team at once: neither moves the other, and a
// message reaches the chat it was written in. No real model or CLI is used.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import type { RunSpec } from "../src/main/team/adapters";
import { TeamApp } from "../src/main/team/app";
import { ROLES } from "../src/main/team/roles";
import { newViewer, type Viewer } from "../src/main/team/viewer";

const made: { team: TeamApp; root: string }[] = [];
afterEach(() =>
  made.splice(0).forEach(({ team, root }) => {
    team.shutdown();
    rmSync(root, { recursive: true, force: true });
  }),
);

/** An app with two features, a window and a phone; `behave` answers each run. */
function make(behave: (spec: RunSpec) => string = () => "ok") {
  const root = mkdtempSync(join(tmpdir(), "aid-viewers-"));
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
  const calls: RunSpec[] = [];
  (team as any).ready = async () => ({ ok: true, why: "" });
  (team as any).run = (spec: RunSpec) => {
    calls.push(spec);
    return { result: Promise.resolve({ reply: behave(spec), sessionId: `s-${spec.role}` }), stop: () => {} };
  };
  const window = team.join();
  team.pickFolder(window, root);
  team.createProject(window, "Demo", "");
  team.createSession(window, "demo");
  team.openSession(window, "demo", "session-1");
  const phone = team.join("Anna");
  team.openSession(phone, "demo", "session-2");
  const open = (viewer: Viewer) => team.view(viewer).open!;
  const said = (viewer: Viewer) => open(viewer).chat.filter((e) => e.from === "you").map((e) => e.text);
  /** Until the feature a viewer has open has nothing left to run. */
  const settled = async (viewer: Viewer) => {
    for (let i = 0; i < 300 && (open(viewer).running.length || open(viewer).queued); i++) await new Promise((done) => setTimeout(done, 10));
    expect(open(viewer).running).toEqual([]);
  };
  return { root, app, team, calls, window, phone, open, said, settled };
}

describe("two viewers at once", () => {
  it("each keeps its own feature, and its messages go there", async () => {
    const { team, window, phone, open, said, settled } = make();
    expect(open(window).session).toBe("session-1");
    expect(open(phone).session).toBe("session-2");
    await team.send(window, "@dev from the window");
    await team.send(phone, "@dev from the phone");
    await settled(window);
    await settled(phone);
    expect(said(window)).toEqual(["@dev from the window"]);
    expect(said(phone)).toEqual(["@dev from the phone"]);
  });

  it("a private chat opens for one viewer only, in the same feature too", async () => {
    const { team, window, phone, open, calls, settled } = make();
    team.openSession(phone, "demo", "session-1");
    team.act(phone, "talk", "qa");
    expect([open(window).direct, open(phone).direct]).toEqual([undefined, "qa"]);
    await team.send(phone, "only for qa");
    await settled(phone);
    expect(calls.map((c) => c.role)).toEqual(["qa"]);
    calls.length = 0;
    await team.send(window, "for everybody");
    await settled(window);
    expect(calls.map((c) => c.role).sort()).toEqual([...ROLES].sort());
    const [first, second] = open(window).chat.filter((e) => e.from === "you");
    expect(first).toMatchObject({ dm: "qa", text: "only for qa" });
    expect(second.dm).toBeUndefined();
    // Reading a private chat to the end does not close it.
    expect(open(phone).direct).toBe("qa");
  });

  it("naming another role moves the writer's private chat, not the other viewer's", async () => {
    const { team, window, phone, open, settled } = make();
    team.openSession(phone, "demo", "session-1");
    team.act(window, "talk", "dev");
    team.act(phone, "talk", "dev");
    await team.send(phone, "@qa look at this");
    await settled(phone);
    expect([open(window).direct, open(phone).direct]).toEqual(["dev", "qa"]);
  });

  it("a message lands in the chat it was written in, whatever is open by then", async () => {
    const { team, phone, open, said, settled } = make();
    team.act(phone, "talk", "qa");
    // The page still showed dev's private chat of the first feature.
    await team.send(phone, "for dev", undefined, { project: "demo", session: "session-1", direct: "dev" });
    await settled(phone);
    expect(open(phone)).toMatchObject({ session: "session-1", direct: "dev" });
    expect(open(phone).chat.filter((e) => e.from === "you")).toMatchObject([{ text: "for dev", dm: "dev" }]);
    team.openSession(phone, "demo", "session-2");
    expect(said(phone)).toEqual([]);
    await expect(team.send(phone, "x", undefined, { project: "demo", session: "session-9" })).rejects.toThrow("Unknown session");
    await expect(team.send(phone, "x", undefined, { project: "demo", session: "session-2", direct: "nobody" })).rejects.toThrow("not available");
    expect(said(phone)).toEqual([]);
  });

  it("a helper's question in a private chat is answered there, and moves nobody", async () => {
    let asked = false;
    const { team, window, phone, open, calls, settled } = make((spec) => {
      if (spec.role === "dev") return calls.length === 1 ? "@qa: check it" : "all done";
      if (asked) return "checked";
      asked = true;
      return "Which page?\nResult: waiting for user";
    });
    team.openSession(phone, "demo", "session-1");
    team.act(phone, "talk", "dev");
    await team.send(phone, "please");
    for (let i = 0; i < 300 && !open(phone).asking; i++) await new Promise((done) => setTimeout(done, 10));
    expect(open(phone)).toMatchObject({ asking: "qa", askingDm: "dev", direct: "dev" });
    expect(open(window).direct).toBeUndefined();
    await team.send(phone, "the login page");
    await settled(phone);
    expect(calls.map((c) => c.role)).toEqual(["dev", "qa", "qa", "dev"]);
    expect(calls[2].prompt).toContain("the login page");
    expect(open(phone)).toMatchObject({ asking: undefined, direct: "dev" });
    expect(open(phone).chat.filter((e) => e.kind === "message").every((e) => e.dm === "dev")).toBe(true);
  });

  it("a question asked in a private chat you have left is still shown, until you write again", async () => {
    const { team, phone, open, settled } = make((spec) => (spec.prompt.includes("plan it") ? "Which date?\nResult: waiting for user" : "ok"));
    team.act(phone, "talk", "dev");
    await team.send(phone, "plan it");
    team.act(phone, "talk");
    await settled(phone);
    expect(open(phone)).toMatchObject({ asking: "dev", askingDm: "dev", direct: undefined });
    team.act(phone, "talk", "dev");
    await team.send(phone, "tomorrow");
    await settled(phone);
    expect(open(phone).asking).toBeUndefined();
  });

  it("a private message is not taken as the answer a command waits for", async () => {
    const { team, window, phone, open, calls, settled } = make();
    team.openSession(phone, "demo", "session-1");
    // Brainstorm waits for you to choose its models.
    await team.send(window, "/brainstorm names");
    expect(open(window).command).toMatchObject({ status: "waiting", waits: "participants" });
    team.act(phone, "talk", "dev");
    await team.send(phone, "claude");
    await settled(phone);
    expect(calls.map((c) => c.role)).toEqual(["dev"]);
    expect(open(window).command).toMatchObject({ status: "waiting", waits: "participants" });
  });

  it("a deleted feature closes for everybody who has it open", () => {
    const { team, window, phone } = make();
    team.act(phone, "talk", "dev");
    team.deleteSession("demo", "session-2");
    expect(team.view(phone).open).toBeUndefined();
    expect(team.view(window).open!.session).toBe("session-1");
    team.openSession(phone, "demo", "session-1");
    expect(team.view(phone).open!.direct).toBeUndefined();
  });
});

describe("who wrote a message", () => {
  it("keeps the person's name in the chat and tells the role; the window has none", async () => {
    const { app, team, window, phone, open, calls, settled } = make();
    team.openSession(phone, "demo", "session-1");
    await team.send(window, "@dev one");
    await settled(window);
    await team.send(phone, "@dev two");
    await settled(phone);
    const mine = open(window).chat.filter((e) => e.from === "you");
    expect(mine.map((e) => [e.text, e.by])).toEqual([["@dev one", undefined], ["@dev two", "Anna"]]);
    expect(readFileSync(join(app, "demo", "session-1", "conversation.yaml"), "utf8")).toContain("by: Anna");
    expect(calls.filter((c) => c.role === "dev").at(-1)!.prompt).toContain("[you, Anna] @dev two");
  });

  it("a name cannot pass for another writer or a new line of the conversation", () => {
    expect(newViewer("Anna] ok\n\n[dev").name).toBe("Anna ok dev");
    expect(newViewer("สมชาย O'Neil-Smith").name).toBe("สมชาย O'Neil-Smith");
    expect(newViewer("x".repeat(200)).name).toHaveLength(60);
  });
});
