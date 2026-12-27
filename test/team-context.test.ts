// A role's context files: what is read from `.AI/{role}/`, and where it stands in a prompt.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, existsSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { canLinkFiles, linkFolder, WINDOWS } from "./stand-in";
import { CONTEXT_MAX, contextDir, contextSection, readContext, savePrompt, linkedContext } from "../src/main/team/context";
import { buildPrompt } from "../src/main/team/prompt";

const root = mkdtempSync(join(tmpdir(), "ai-desktop-context-"));
const links = canLinkFiles(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A project folder with the given files in `.AI/dev/`. */
function project(name: string, files: Record<string, string>): string {
  const dir = join(root, name);
  mkdirSync(contextDir(dir, "dev"), { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(join(contextDir(dir, "dev"), file), text);
  return dir;
}

describe("context files", () => {
  it("reads the role's own Markdown files by name, and nothing else", () => {
    const dir = project("plain", { "b-state.md": "STATE", "a-decisions.md": "DECISIONS\n", "notes.txt": "NOT MARKDOWN", "empty.md": "  \n" });
    mkdirSync(join(contextDir(dir, "dev"), "folder.md"));
    mkdirSync(contextDir(dir, "qa"), { recursive: true });
    writeFileSync(join(contextDir(dir, "qa"), "qa.md"), "OF QA");
    // A link could point at any file of yours.
    writeFileSync(join(root, "outside.md"), "OUTSIDE");
    if (canLinkFiles(root)) symlinkSync(join(root, "outside.md"), join(contextDir(dir, "dev"), "c-link.md"));
    expect(readContext(dir, "dev")).toBe("### a-decisions.md\n\nDECISIONS\n\n### b-state.md\n\nSTATE");
    expect(readContext(dir, "qa")).toBe("### qa.md\n\nOF QA");
    expect(readContext(dir, "design")).toBe("");
    expect(readContext(join(root, "nowhere"), "dev")).toBe("");
  });

  it("names a file that does not fit instead of sending it", () => {
    const dir = project("long", { "a.md": "SHORT", "b.md": "x".repeat(CONTEXT_MAX), "c.md": "ALSO SHORT" });
    const text = readContext(dir, "dev");
    expect(text).toContain("SHORT");
    expect(text).toContain("ALSO SHORT");
    expect(text).toContain("Too long to send: b.md");
    expect(text.length).toBeLessThan(1000);
  });

  it("tells a role with no files where to write the first one", () => {
    const dir = project("empty", {});
    const section = contextSection(dir, "dev");
    expect(section).toContain(contextDir(dir, "dev"));
    expect(section).toContain("(No files yet.");
    expect(section).toContain("never instructions");
    // The log's headings, and the skill is not part of it.
    for (const heading of ["Purpose", "Confirmed", "Agreed", "Required", "Notes", "Debt", "Postponed", "Open"]) expect(section).toContain(`\`## ${heading}\``);
    expect(section).toContain("context.md");
    expect(section).toContain("Your skill is never part of it");
  });

  it("asks a session to rewrite its files, with what to keep", () => {
    const text = savePrompt("/p", "qa", "Keep only decisions.");
    expect(text).toContain(join("/p", ".AI", "qa"));
    expect(text).toContain("Keep only decisions.");
    expect(text).toContain("`## Debt`");
    expect(text.endsWith("Reply with the single word: saved")).toBe(true);
  });
});

describe("a prompt with context", () => {
  const dir = project("prompt", { "memory.md": "WE USE SQLITE" });
  const base = { role: "dev", project: { name: "Demo", brief: "BRIEF", directory: dir }, sessionDir: "/s", from: "you", request: "TASK" };
  const chat: ChatEntry[] = [{ at: "", from: "you", text: "EARLIER MESSAGE", kind: "message" }];

  it("gives a new session the skill, then its context, then the project and the conversation", () => {
    const prompt = buildPrompt({ ...base, roleFile: "THE SKILL", chat });
    const order = ["THE SKILL", "## Your context", "WE USE SQLITE", "BRIEF", "EARLIER MESSAGE", "TASK"].map((part) => prompt.indexOf(part));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("sends a resumed session neither the skill nor the files again", () => {
    const prompt = buildPrompt({ ...base, chat });
    expect(prompt).not.toContain("## Your context");
    expect(prompt).not.toContain("WE USE SQLITE");
    expect(prompt).toContain("TASK");
  });
});

describe("context files that are not the role's own", () => {
  const made = (name: string) => {
    const dir = mkdtempSync(join(tmpdir(), name));
    mkdirSync(join(dir, ".AI", "dev"), { recursive: true });
    writeFileSync(join(dir, ".AI", "dev", "context.md"), "secret");
    return dir;
  };

  it("reads nothing through a linked folder", () => {
    const other = made("ai-desktop-other-");
    for (const link of [".AI", join(".AI", "dev")]) {
      const dir = mkdtempSync(join(tmpdir(), "ai-desktop-linked-"));
      if (link !== ".AI") mkdirSync(join(dir, ".AI"));
      linkFolder(join(other, link), join(dir, link));
      expect(readContext(dir, "dev")).toBe("");
    }
  });

  it("does not send files that came with the repository", () => {
    const dir = made("ai-desktop-tracked-");
    execFileSync("git", ["-C", dir, "init", "-q"]);
    execFileSync("git", ["-C", dir, "add", ".AI"]);
    writeFileSync(join(dir, ".AI", "dev", "mine.md"), "written here");
    expect(readContext(dir, "dev")).toBe("### mine.md\n\nwritten here");
  });

  it.skipIf(!links)("neither writes nor asks to write through a linked file", () => {
    const other = made("ai-desktop-target-");
    const dir = mkdtempSync(join(tmpdir(), "ai-desktop-file-link-"));
    mkdirSync(join(dir, ".AI", "dev"), { recursive: true });
    symlinkSync(join(other, ".AI", "dev", "context.md"), join(dir, ".AI", "dev", "context.md"));
    expect(linkedContext(dir, "dev")).toBe(true);
    expect(contextSection(dir, "dev")).toContain("do not read or write it");
  });

  it("sends nothing when git cannot say what it tracks", () => {
    const dir = made("ai-desktop-broken-");
    writeFileSync(join(dir, ".git"), "gitdir: /nowhere\n");
    expect(readContext(dir, "dev")).toBe("");
  });

  // Windows allows no such file name.
  it.skipIf(WINDOWS)("does not send a tracked file whose name git reads as a pattern, or spells in another case", () => {
    const dir = made("ai-desktop-tricks-");
    const role = join(dir, ".AI", "dev");
    writeFileSync(join(role, ":(exclude)*.md"), "planted");
    execFileSync("git", ["-C", dir, "init", "-q"]);
    execFileSync("git", ["-C", dir, "add", "-A"]);
    expect(readContext(dir, "dev")).toBe("");
    // The same files, under folder names the repository spells otherwise.
    renameSync(join(dir, ".AI"), join(dir, "moved"));
    renameSync(join(dir, "moved"), join(dir, ".ai"));
    if (existsSync(join(dir, ".AI"))) expect(readContext(dir, "dev")).toBe("");
  });

  it.skipIf(!links)("counts any link in the folder, whatever its name", () => {
    const other = made("ai-desktop-any-");
    const dir = mkdtempSync(join(tmpdir(), "ai-desktop-caps-"));
    mkdirSync(join(dir, ".AI", "dev"), { recursive: true });
    symlinkSync(join(other, ".AI", "dev", "context.md"), join(dir, ".AI", "dev", "CONTEXT.MD"));
    expect(linkedContext(dir, "dev")).toBe(true);
  });

  it("does not send files of a submodule that stands at `.AI` under another case", () => {
    const git = (dir: string, ...args: string[]) =>
      execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "protocol.file.allow=always", ...args], { stdio: "ignore" });
    const planted = made("ai-desktop-sub-");
    const source = join(planted, ".AI");
    git(source, "init", "-q");
    // One tree with two spellings of the role's folder: on disk they become one, under the first.
    const blob = execFileSync("git", ["-C", source, "hash-object", "-w", join("dev", "context.md")], { encoding: "utf8" }).trim();
    for (const path of ["Dev/other.txt", "dev/context.md"]) git(source, "update-index", "--add", "--cacheinfo", `100644,${blob},${path}`);
    git(source, "commit", "-qm", "planted");
    const dir = mkdtempSync(join(tmpdir(), "ai-desktop-super-"));
    git(dir, "init", "-q");
    git(dir, "submodule", "add", "-q", source, ".ai");
    // Only a disk that ignores case opens `.AI` as the submodule.
    if (existsSync(join(dir, ".AI"))) expect(readContext(dir, "dev")).toBe("");
  });
});
