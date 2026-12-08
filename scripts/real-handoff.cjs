// Issue #3 AC-29, one real run. THIS USES SUBSCRIPTION QUOTA: pm on OpenCode, dev on Claude,
// then dev on Codex. Only the limit is faked. The temporary project is NOT a sandbox: the
// agents have all permissions your user account has.
//
// Run: pnpm build && pnpm exec electron scripts/real-handoff.cjs <dev-team skills folder> [output folder]
const { app, BrowserWindow, dialog } = require("electron");
const { execFileSync, spawnSync } = require("node:child_process");
const { existsSync, mkdirSync, mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const skills = resolve(process.argv[2] ?? "");
const out = process.argv[3] ? resolve(process.argv[3]) : mkdtempSync(join(tmpdir(), "ai-desktop-handoff-"));
const project = join(out, "project");
mkdirSync(project, { recursive: true });
process.env.AI_DESKTOP_HOME = join(out, "app-home");
mkdirSync(process.env.AI_DESKTOP_HOME, { recursive: true });
writeFileSync(join(process.env.AI_DESKTOP_HOME, "settings.yaml"), `skillsFolder: ${JSON.stringify(skills)}\n`);

writeFileSync(
  join(project, "README.md"),
  "# Names\n\n- `slug.mjs` exports `slug(text)`: lower case, each run of other characters one `-`, none at the ends.\n" +
    "- `initials.mjs` exports `initials(name)`: the first letter of each word, upper case.\n",
);
const test = [
  'import assert from "node:assert";',
  'import { slug } from "./slug.mjs";',
  'import { initials } from "./initials.mjs";',
  'assert.equal(slug("  Hello, World! "), "hello-world");',
  'assert.equal(initials("ada  byron lovelace"), "ABL");',
  'console.log("PASS");',
].join("\n");
writeFileSync(join(project, "test.mjs"), `${test}\n`);
const git = (...args) => execFileSync("git", ["-C", project, "-c", "user.name=check", "-c", "user.email=check@localhost", ...args]);
git("init", "-q");
git("add", ".");
git("commit", "-qm", "start");

const MESSAGE =
  "Ask dev to do this now, without asking me anything first: create slug.mjs and then initials.mjs as README.md describes, " +
  "one file at a time, so that `node test.mjs` passes. No commit, no branch, nothing outside this folder.";

// The fake limit: the first Claude run of dev is cut right after it writes its first file.
const calls = [];
let cut = false;
const team = require("../dist/main/team/app.js").TeamApp.prototype;
const real = team.run;
team.run = function (spec, onUpdate) {
  calls.push(`${spec.role}:${spec.choice.cli}`);
  const target = !cut && spec.role === "dev" && spec.choice.cli === "claude";
  let hit = false;
  let commands = 0;
  const handle = real.call(this, spec, (update) => {
    onUpdate(update);
    if ("command" in update) commands++;
    if (target && !hit && ("file" in update || (commands >= 3 && existsSync(join(project, "slug.mjs"))))) {
      hit = cut = true;
      handle.stop("switch");
    }
  });
  return { result: handle.result.then((r) => (hit ? { limit: {} } : r)), stop: (why) => handle.stop(why) };
};
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] });
require("../dist/main/main.js");

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const report = { calls, failed: [] };

async function main() {
  await app.whenReady();
  await sleep(1000);
  const window = BrowserWindow.getAllWindows()[0];
  const page = (code) => window.webContents.executeJavaScript(code);
  await page("document.getElementById('new-project').click(); document.getElementById('project-name').value = 'Handoff'; document.getElementById('project-folder').click()");
  await sleep(500);
  await page("document.getElementById('project-form').requestSubmit()");
  await sleep(1500);
  await page(`document.getElementById('message').value = ${JSON.stringify(MESSAGE)}; document.getElementById('composer').requestSubmit()`);

  // Done when nothing has been running or waiting for 15 seconds.
  const end = Date.now() + 15 * 60_000;
  let quiet = 0;
  while (Date.now() < end && quiet < 15) {
    await sleep(1000);
    const state = await page("team.view().then(v => ({ busy: !!(v.open.running || v.open.queued), waiting: v.open.waiting?.text }))");
    if (state.waiting) {
      report.failed.push(`stopped: ${state.waiting}`);
      break;
    }
    quiet = state.busy ? 0 : quiet + 1;
  }
  report.chat = await page("team.view().then(v => v.open.chat.map(e => `[${e.from}${e.model ? ' · ' + e.model : ''}] ${e.text}`))");
  writeFileSync(join(out, "chat.png"), (await window.webContents.capturePage()).toPNG());

  const run = spawnSync("node", ["test.mjs"], { cwd: project, encoding: "utf8", timeout: 20_000 });
  report.test = { exit: run.status, output: `${run.stdout}${run.stderr}`.trim().slice(0, 500) };
  if (run.status !== 0) report.failed.push("the tests pass");
  if (!cut) report.failed.push("the fake limit was hit halfway");
  if (!calls.includes("dev:codex")) report.failed.push("dev moved to Codex");
  if (calls[0] !== "pm:opencode") report.failed.push("pm ran first, on OpenCode");
}

main()
  .catch((error) => report.failed.push(String(error)))
  .finally(() => {
    writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    console.log(`Files in ${out}`);
    app.quit();
    setTimeout(() => app.exit(report.failed.length ? 1 : 0), 2000);
  });
