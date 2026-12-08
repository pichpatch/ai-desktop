import { statSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Store } from "../src/main/store";
import { temp } from "./helpers";

describe("project files", () => {
  it("keeps safe, unique folder names, readable by the owner only", () => {
    const root = join(temp(), "data");
    const store = new Store(root);
    const first = store.createProject("../My App!", "/tmp", "");
    const second = store.createProject("My App", "/tmp", "");
    const thai = store.createProject("ทดสอบ", "/tmp", "");
    const skills = store.createProject("skills", "/tmp", "");
    expect([first, second, thai, skills]).toEqual(["my-app", "my-app-2", "project", "skills-2"]);
    expect(statSync(root).mode & 0o777).toBe(0o700);
    expect(statSync(join(root, first, "project.yaml")).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(root, first)).filter((f) => f.includes(".tmp"))).toEqual([]);
  });

  it("AC-03 keeps a changed model order after a restart", () => {
    const root = temp();
    const store = new Store(root);
    const project = store.createProject("A", "/tmp", "");
    const session = store.projects()[0].sessions[0].id;
    const models = store.session(project, session).config().roles.dev.models;
    store.session(project, session).update((config) => (config.roles.dev.models = [models[1], models[0]]));
    const again = new Store(root).session(project, session).config();
    expect(again.roles.dev.models.map((m) => m.cli)).toEqual(["codex", "claude"]);
    expect(Object.keys(again.roles)).toHaveLength(16);
  });

  it("refuses ids it did not make", () => {
    const store = new Store(temp());
    store.createProject("A", "/tmp", "");
    expect(() => store.session("..", "x")).toThrow();
    expect(() => store.session("a", "../..")).toThrow();
  });
});
