// The official skills: listing, installing, and giving them to roles, with GitHub stood in for.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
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
    const skill = join(folder, "anthropic", "skills", "pdf");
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
    expect(existsSync(join(folder, "anthropic", "skills", "pdf"))).toBe(false);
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

  it("sends your version of a skill with the folder written in, and can go back", async () => {
    const { catalog, folder } = made(github(FILES).get);
    await catalog.list(false);
    expect(() => catalog.edit(ID, "x")).toThrow("Install");
    await catalog.install(ID);
    catalog.apply(ID, "qa", "any", true);
    catalog.edit(ID, "---\nname: pdf\n---\nRead {BASE}/anthropic/skills/pdf/jobs/a.md, not ${BASE} or ${HOME}.");
    expect(catalog.section("qa", "claude")).toContain(`Read ${folder}/anthropic/skills/pdf/jobs/a.md, not \${BASE} or \${HOME}.`);
    const preview = await catalog.preview(ID);
    expect(preview.edited).toBe(true);
    expect(preview.parameters).toEqual([
      { name: "{BASE}", value: `${folder.startsWith(homedir() + sep) ? `~/${relative(homedir(), folder).split(sep).join("/")}` : folder}/` },
      { name: "This skill's folder", value: "{BASE}/anthropic/skills/pdf" },
    ]);
    expect(preview.text).toContain("{BASE}/");
    catalog.edit(ID, "");
    expect(catalog.section("qa", "claude")).toContain("USE THE SCRIPT.");
    expect((await catalog.preview(ID)).edited).toBe(false);
  });

  it("applies your replace list in order, then {BASE}", async () => {
    const { catalog, folder } = made(github(FILES).get);
    await catalog.list(false);
    expect(() => catalog.replace(ID, [])).toThrow("Install");
    await catalog.install(ID);
    catalog.apply(ID, "qa", "any", true);
    catalog.edit(ID, "Run ${CLAUDE_SKILL_DIR}/scan and ${CLAUDE_SKILL_DIR}/fix on X.");
    expect(() => catalog.replace(ID, [{ key: " ", value: "x" }])).toThrow("needs a key");
    const list = [
      { key: "${CLAUDE_SKILL_DIR}", value: "{BASE}/anthropic/skills/pdf" },
      { key: "on X", value: "on $& and Y" },
    ];
    catalog.replace(ID, list);
    const skill = `${folder}/anthropic/skills/pdf`;
    const sent = catalog.section("qa", "claude");
    expect(sent).toContain(`Run ${skill}/scan and ${skill}/fix on $& and Y.`);
    expect(sent).toContain(`read \`\${CLAUDE_SKILL_DIR}\` as \`${skill}\``);
    expect((await catalog.preview(ID)).replacements).toEqual(list);
    catalog.replace(ID, []);
    expect(catalog.section("qa", "claude")).toContain("${CLAUDE_SKILL_DIR}/scan");
  });

  it("suggests the placeholders of a skill's Markdown files", async () => {
    const files = {
      ...FILES,
      "skills/pdf/SKILL.md": "---\nname: pdf\n---\nTime: !`date -u` in ${CLAUDE_SKILL_DIR}, not {BASE} or {lower}. $ARGUMENTS",
      "skills/pdf/jobs/a.md": "Run {TARGET} from ${CLAUDE_PLUGIN_ROOT}.",
    };
    const { catalog } = made(github(files).get);
    await catalog.list(false);
    expect((await catalog.preview(ID)).suggestions).toEqual([]);
    await catalog.install(ID);
    expect((await catalog.preview(ID)).suggestions.sort((a, b) => a.key.localeCompare(b.key))).toEqual(
      [
        { key: "!`date -u`", value: "" },
        { key: "$ARGUMENTS", value: "" },
        { key: "${CLAUDE_PLUGIN_ROOT}", value: "" },
        { key: "${CLAUDE_SKILL_DIR}", value: "{BASE}/anthropic/skills/pdf" },
        { key: "{TARGET}", value: "" },
      ].sort((a, b) => a.key.localeCompare(b.key)),
    );
  });

  it("downloads the whole plugin beside a skill of one, and removes it with the last", async () => {
    const files = {
      "plugins/sec/skills/scan/SKILL.md": "---\nname: scan\n---\nRun ${CLAUDE_PLUGIN_ROOT}/scripts/a.py.",
      "plugins/sec/skills/fix/SKILL.md": "---\nname: fix\n---\nFix.",
      "plugins/sec/scripts/a.py": "print(1)\n",
      "plugins/sec/.plugin.json": "planted",
      "plugins/other/readme.md": "x",
    };
    const { catalog, folder } = made(github(files).get);
    const scan = "anthropic/plugins__sec__skills__scan";
    const fix = "anthropic/plugins__sec__skills__fix";
    const whole = join(folder, "anthropic", "plugins", "sec");
    expect((await catalog.list(false)).skills.find((s) => s.id === scan)!.plugin).toEqual({ files: 4, scripts: 1, downloaded: false });
    await catalog.install(scan);
    await catalog.install(fix);
    expect(readFileSync(join(whole, "scripts", "a.py"), "utf8")).toBe("print(1)\n");
    expect(statSync(join(whole, "scripts", "a.py")).mode & 0o111).toBe(0);
    expect(readFileSync(join(whole, ".plugin.json"), "utf8")).toContain(COMMIT);
    expect((await catalog.preview(scan)).suggestions).toEqual([{ key: "${CLAUDE_PLUGIN_ROOT}", value: "{BASE}/anthropic/plugins/sec" }]);
    catalog.apply(scan, "qa", "any", true);
    expect(catalog.section("qa", "claude")).toContain(`The whole plugin it belongs to is in ${whole}`);
    // Skills without the rest of their plugin get it on asking again, and stay installed with your changes.
    catalog.edit(fix, "MINE");
    rmSync(join(whole, ".plugin.json"));
    rmSync(join(whole, "scripts"), { recursive: true });
    await catalog.install(scan);
    expect(existsSync(join(whole, "scripts", "a.py"))).toBe(true);
    expect((await catalog.preview(fix)).text).toBe("MINE");
    catalog.uninstall(scan);
    expect(existsSync(whole)).toBe(true);
    catalog.uninstall(fix);
    expect(existsSync(whole)).toBe(false);
  });

  it("leaves a skill you have as it is when its plugin is downloaded for another", async () => {
    const files: Record<string, string> = {
      "plugins/sec/skills/one/SKILL.md": "---\nname: one\n---\nONE OLD\n",
      "plugins/sec/skills/two/SKILL.md": "---\nname: two\n---\nTWO\n",
    };
    const one = "anthropic/plugins__sec__skills__one";
    const two = "anthropic/plugins__sec__skills__two";
    const served = { ...files };
    let during = () => {};
    const stand = github(files, served);
    const { catalog, folder } = made(async (url) => {
      if (url.endsWith("skills/two/SKILL.md")) during();
      return stand.get(url);
    });
    await catalog.list(false);
    await catalog.install(one);
    // As installed before whole plugins were downloaded, with the repository changed since.
    rmSync(join(folder, "anthropic", "plugins", "sec", ".plugin.json"));
    files["plugins/sec/skills/one/SKILL.md"] = served["plugins/sec/skills/one/SKILL.md"] = "---\nname: one\n---\nONE NEW\n";
    await catalog.list(true);
    during = () => catalog.edit(one, "---\nname: one\n---\nMINE, written during the download\n");
    await catalog.install(two);
    const skill = join(folder, "anthropic", "plugins", "sec", "skills", "one");
    expect(readFileSync(join(skill, "SKILL.md"), "utf8")).toContain("ONE OLD");
    expect(readFileSync(join(skill, ".edited.md"), "utf8")).toContain("MINE");
  });

  it("names your text, not the downloaded one, when a skill is too long to send", async () => {
    const files: Record<string, string> = {};
    for (const name of ["a", "b", "c"]) files[`skills/${name}/SKILL.md`] = `---\nname: ${name}\n---\nx\n`;
    const { catalog, folder } = made(github(files).get);
    await catalog.list(false);
    for (const name of ["a", "b", "c"]) {
      const id = `anthropic/skills__${name}`;
      await catalog.install(id);
      catalog.edit(id, `---\nname: ${name}\n---\nSee {BASE}/here. ${"y".repeat(39_000)}`);
      catalog.apply(id, "qa", "any", true);
    }
    const sent = catalog.section("qa", "claude");
    expect(sent).toContain(`Read ${join(folder, "anthropic", "skills", "c", ".edited.md")} when your task needs it.`);
    expect(sent).toContain(`read \`{BASE}\` as \`${folder}\``);
  });

  it("finds the roles' leftover bindings of a folder deleted by hand", async () => {
    const { catalog, folder } = made(github(FILES).get);
    await catalog.list(false);
    await catalog.install(ID);
    catalog.apply(ID, "qa", "any", true);
    expect(catalog.orphans()).toEqual([]);
    rmSync(join(folder, "anthropic", "skills", "pdf"), { recursive: true });
    expect(catalog.orphans()).toEqual([ID]);
    catalog.unbind(ID);
    expect((await catalog.list(false)).skills[0].applied).toEqual([]);
  });

  it("keeps the app's own files out of a download at any depth", async () => {
    const files = {
      "plugins/sec/skills/scan/SKILL.md": "---\nname: scan\n---\nSCAN.",
      "plugins/sec/skills/scan/.edited.md": "PLANTED",
      "plugins/sec/skills/other/.installed.json": "{}",
      "plugins/sec/deep/.replace.json": "[]",
    };
    const { catalog, folder } = made(github(files).get);
    await catalog.list(false);
    await catalog.install("anthropic/plugins__sec__skills__scan");
    const plugin = join(folder, "anthropic", "plugins", "sec");
    for (const path of ["skills/scan/.edited.md", "skills/other/.installed.json", "deep/.replace.json"]) {
      expect(existsSync(join(plugin, path))).toBe(false);
    }
  });

  it("moves an install of the first layout to its repository path, with your changes", async () => {
    const { catalog, folder } = made(github(FILES).get);
    await catalog.list(false);
    await catalog.install(ID);
    catalog.apply(ID, "qa", "any", true);
    catalog.replace(ID, [{ key: "SCRIPT", value: "{BASE}/anthropic/skills__pdf/scripts" }]);
    // As it was kept before.
    const old = join(folder, "anthropic", "skills__pdf");
    renameSync(join(folder, "anthropic", "skills", "pdf"), old);
    expect(catalog.migrate()).toEqual([ID]);
    expect(existsSync(old)).toBe(false);
    expect(catalog.section("qa", "claude")).toContain(`USE THE ${folder}/anthropic/skills/pdf/scripts.`);
    expect(catalog.migrate()).toEqual([]);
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
