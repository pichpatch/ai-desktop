// The official skills: listing, installing, and giving them to roles, with GitHub stood in for.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Catalog, type Get, SOURCES } from "../src/main/team/catalog";

const root = mkdtempSync(join(tmpdir(), "ai-desktop-catalog-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const COMMIT = "a".repeat(40);
const hash = (text: string) => createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0${text}`).digest("hex");

/** GitHub with these files in anthropics/skills and nothing in the others; `served` can lie. */
function github(files: Record<string, string>, served: Record<string, string> = files) {
  const asked: string[] = [];
  const get: Get = async (url) => {
    asked.push(url);
    const reply = (value: unknown) => ({ status: 200, body: Buffer.from(typeof value === "string" ? value : JSON.stringify(value)) });
    if (url.endsWith("/commits/main")) return reply({ sha: COMMIT });
    if (url.includes("/git/trees/")) {
      const tree = url.includes(`/${SOURCES[0].repo}/`)
        ? Object.entries(files).map(([path, text]) => ({ path, type: "blob", mode: path.endsWith("link") ? "120000" : "100644", sha: hash(text), size: text.length }))
        : [];
      return reply({ tree });
    }
    const path = decodeURIComponent(url.split(`${COMMIT}/`)[1]);
    return path in served ? reply(served[path]) : { status: 404, body: Buffer.alloc(0) };
  };
  return { get, asked };
}

const FILES = {
  "skills/pdf/SKILL.md": "---\nname: pdf\ndescription: Reads PDF files\n---\n\n# PDF\n\nUSE THE SCRIPT.\n",
  "skills/pdf/scripts/read.py": "print(1)\n",
  "skills/pdf/link": "/etc/hosts",
  "template/SKILL.md": "---\nname: template\n---\n",
};
const ID = "anthropic/skills__pdf";
const made = (get: Get) => {
  const folder = mkdtempSync(join(root, "c-"));
  return { folder, catalog: new Catalog(folder, get) };
};

describe("the official skills", () => {
  it("lists them once, and reads the repositories again only when asked", async () => {
    const { get, asked } = github(FILES);
    const { catalog } = made(get);
    const [first, second] = await Promise.all([catalog.list(false), catalog.list(false)]);
    expect(first).toEqual(second);
    expect(first).toEqual({
      why: "",
      skills: [{ id: ID, name: "pdf", about: "Reads PDF files", source: "anthropics/skills", madeFor: "Claude", installed: false, applied: [] }],
    });
    const calls = asked.length;
    await catalog.list(false);
    expect(asked.length).toBe(calls);
    await catalog.list(true);
    // The description is known already, so only the commits and trees are asked again.
    expect(asked.length).toBe(calls + SOURCES.length * 2);
    expect(asked.every((url) => /^https:\/\/(api\.github\.com|raw\.githubusercontent\.com)\//.test(url))).toBe(true);
  });

  it("installs ordinary files only, none executable, and uninstalls them", async () => {
    const { catalog, folder } = made(github(FILES).get);
    await catalog.list(false);
    expect((await catalog.preview(ID)).scripts).toEqual(["scripts/read.py"]);
    await catalog.install(ID);
    const skill = join(folder, "anthropic", "skills__pdf");
    expect(readFileSync(join(skill, "scripts", "read.py"), "utf8")).toBe("print(1)\n");
    expect(statSync(join(skill, "scripts", "read.py")).mode & 0o111).toBe(0);
    expect(existsSync(join(skill, "link"))).toBe(false);
    expect((await catalog.list(false)).skills[0].installed).toBe(true);
    catalog.uninstall(ID);
    expect(existsSync(skill)).toBe(false);
  });

  it("installs nothing when a file is not the one the list names", async () => {
    const { catalog, folder } = made(github(FILES, { ...FILES, "skills/pdf/scripts/read.py": "print(2)\n" }).get);
    await catalog.list(false);
    await expect(catalog.install(ID)).rejects.toThrow("is not the file");
    expect(existsSync(join(folder, "anthropic", "skills__pdf"))).toBe(false);
  });

  it("gives an installed skill to the chosen role on the chosen AI only", async () => {
    const { catalog } = made(github(FILES).get);
    await catalog.list(false);
    expect(() => catalog.apply(ID, "qa", "claude", true)).toThrow("Install");
    await catalog.install(ID);
    catalog.apply(ID, "qa", "claude", true);
    expect(catalog.section("qa", "claude")).toContain("## Added skill: pdf");
    expect(catalog.section("qa", "claude")).toContain("USE THE SCRIPT.");
    expect(catalog.section("qa", "codex")).toBe("");
    expect(catalog.section("dev", "claude")).toBe("");
    catalog.moveRole("qa", "tester");
    expect(catalog.section("tester", "claude")).toContain("USE THE SCRIPT.");
    catalog.moveRole("tester");
    expect((await catalog.list(false)).skills[0].applied).toEqual([]);
  });

  it("lists a skill whose description fails, says so, and asks again on refresh", async () => {
    const { get } = github(FILES);
    let fail = true;
    const { catalog } = made((url) => (fail && url.endsWith("SKILL.md") ? Promise.resolve({ status: 429, body: Buffer.alloc(0) }) : get(url)));
    for (const view of [await catalog.list(false), await catalog.list(false)]) {
      expect(view.skills.map((s) => [s.name, s.about])).toEqual([["pdf", ""]]);
      expect(view.why).toContain("description");
    }
    fail = false;
    expect((await catalog.list(true)).skills[0].about).toBe("Reads PDF files");
  });

  it("takes no part of a file list, and warns of files a role could run", async () => {
    const { get } = github({ ...FILES, "skills/pdf/bin/run": "#!/bin/sh\n", "skills/pdf/LICENSE": "x" });
    const { catalog } = made(get);
    await catalog.list(false);
    expect((await catalog.preview(ID)).scripts.sort()).toEqual(["bin/run", "scripts/read.py"]);
    await expect(catalog.install(ID, "b".repeat(40))).rejects.toThrow("changed since you read it");
    const cut = made(async (url) => (url.includes("/git/trees/") ? { status: 200, body: Buffer.from('{"truncated":true,"tree":[]}') } : get(url))).catalog;
    expect((await cut.list(false)).why).toContain("only part");
  });

  it("keeps the old list and says why when GitHub refuses", async () => {
    const { get } = github(FILES);
    let refuse = false;
    const { catalog } = made((url) => (refuse ? Promise.resolve({ status: 403, body: Buffer.alloc(0) }) : get(url)));
    await catalog.list(false);
    refuse = true;
    const view = await catalog.list(true);
    expect(view.skills).toHaveLength(1);
    expect(view.why).toContain("limit");
  });
});
