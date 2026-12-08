// What a model taking over is told about the project's git state, in temporary folders.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { gitState } from "../src/main/team/app";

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
