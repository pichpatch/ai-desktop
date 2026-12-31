// Drives the built Team view with stand-in CLIs: no model, quota or real project is used.
// Run: pnpm smoke:team [output folder]
const { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } = require("electron");
// Every request the window makes of the main process is noted, for the tutorial's check that a tour only reads.
const asked = [];
const handle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, run) => handle(channel, (...args) => (asked.push(channel), run(...args)));
// Nothing is opened for real: the addresses handed to the browser are noted.
const opened = [];
shell.openExternal = async (url) => void opened.push(url);
const { mkdirSync, mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const out = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "ai-desktop-team-smoke-"));
const project = join(out, "project");
const skills = join(out, "skills-source");
mkdirSync(project, { recursive: true });
process.env.AI_DESKTOP_HOME = join(out, "app-home");
// The window keeps its menu widths in its own storage, not in your app's.
app.setPath("userData", join(out, "user-data"));
// Nothing opens at your sign-in: the entry is a stand-in on Windows, and its file has another home on macOS.
app.setPath("home", out);
let signIn = false;
if (process.platform === "win32") {
  app.setLoginItemSettings = ({ openAtLogin }) => void (signIn = openAtLogin);
  app.getLoginItemSettings = () => ({ openAtLogin: signIn, executableWillLaunchAtLogin: signIn });
}

// A minimal skills folder, so the run does not depend on yours.
const { ROLES } = require("../dist/main/team/roles.js");
for (const role of ROLES) {
  const folder = join(skills, role);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "SKILL.md"), `# ${role}\n`);
}
mkdirSync(process.env.AI_DESKTOP_HOME, { recursive: true });
writeFileSync(join(process.env.AI_DESKTOP_HOME, "settings.yaml"), `skillsFolder: ${JSON.stringify(skills)}\n`);
// Not the usual port: your own app may be using it.
writeFileSync(join(process.env.AI_DESKTOP_HOME, "web.yaml"), "port: 47813\n");
// A command of your own that needs no GitHub: one role, then a question with a button.
mkdirSync(join(process.env.AI_DESKTOP_HOME, "commands"), { recursive: true });
writeFileSync(
  join(process.env.AI_DESKTOP_HOME, "commands", "note.yaml"),
  "name: note\nabout: Write a note\nsteps:\n  - {role: design, do: write a note}\n  - ask: Keep it?\n    options: [{label: Keep, then: stop}]\n",
);

// Stand-ins replace the Keychain, the usage reading, the login check and the runs before the app starts.
safeStorage.isEncryptionAvailable = () => true;
safeStorage.encryptString = (text) => Buffer.from([...Buffer.from(text)].map((b) => b ^ 0x5a));
let claudeLeft = 62;
require("../dist/main/status.js").allStatuses = async () =>
  [["claude", "Claude"], ["codex", "Codex"], ["opencode", "OpenCode"], ["agy", "Antigravity"]].map(([id, name]) => ({
    id,
    name,
    state: "logged-in",
    detail: "",
    usage: { windows: id === "claude" ? [{ label: "5h", leftPercent: claudeLeft }, { label: "weekly", leftPercent: 80 }] : [], note: "" },
    ...(id === "claude" ? { left: claudeLeft } : {}),
  }));
// The official repositories are stood in for: nothing is asked of GitHub.
const { createHash } = require("node:crypto");
const SKILL = "---\nname: pdf\ndescription: Reads PDF files\n---\n\n# PDF\nSee ${CLAUDE_SKILL_DIR}/jobs.\n";
// Enough others to need more than one page of rows.
const OTHERS = Array.from({ length: 40 }, (_, n) => `skills/x${String(n).padStart(2, "0")}/SKILL.md`);
require("../dist/main/team/catalog.js").Catalog.prototype.fetch = async (url) => {
  await new Promise((done) => setTimeout(done, 300));
  if (url.endsWith("/commits/main")) return Buffer.from(JSON.stringify({ sha: "a".repeat(40) }));
  if (url.includes("/git/trees/")) {
    const sha = createHash("sha1").update(`blob ${SKILL.length}\0${SKILL}`).digest("hex");
    return Buffer.from(JSON.stringify({ tree: url.includes("anthropics/skills") ? ["skills/pdf/SKILL.md", ...OTHERS].map((path) => ({ path, type: "blob", mode: "100644", sha, size: SKILL.length })) : [] }));
  }
  return Buffer.from(SKILL);
};
require("../dist/main/team/app.js").TeamApp.prototype.agyModels = async () => ["gemini-4-hydrogen-low", "gemini-9-smoke-high", "gemini-9-smoke-low"];
require("../dist/main/team/app.js").TeamApp.prototype.ready = async () => ({ ok: true, why: "" });
const calls = [];
require("../dist/main/team/app.js").TeamApp.prototype.run = function (spec, onUpdate) {
  const app = this;
  // The tutorial's section needs an answer that says what it cost; no earlier check sees it.
  if (spec.prompt.includes("tutorial tokens") && spec.role === "design") {
    // The count comes as it does from a CLI: an update during the run.
    onUpdate({ tokens: true, read: 12300, write: 850 });
    const result = new Promise((done) => setTimeout(() => done({ reply: "Counted.", sessionId: "t" }), 100));
    void result.then(() => app.ran());
    return { result, stop: () => {} };
  }
  // A command's calls answer at once and are not counted.
  if (spec.prompt.includes("Command /")) return { result: Promise.resolve({ reply: "Written." }), stop: () => {} };
  // A role that was not named only looks: it reacts and stays out.
  if (spec.prompt.includes("reply with only `not related`") && !spec.prompt.includes("You are the lead role")) return { result: Promise.resolve({ reply: "not related" }), stop: () => {} };
  calls.push(`${spec.role}:${spec.choice.cli}`);
  let end;
  const result = new Promise((done) => (end = done));
  if (calls.length === 1) setTimeout(() => end({ reply: "I will ask qa.\n\n@qa: <b>add</b> a button", sessionId: "a" }), 200);
  else if (calls.length === 2) setTimeout(() => end({ reply: "Button added.", sessionId: "b" }), 200);
  else if (calls.length === 3) setTimeout(() => end({ reply: "Done: the button is there. See https://example.test/a_b and [the guide](https://example.test/guide).", sessionId: "a" }), 200);
  // Any later call stays running until it is stopped.
  void result.then(() => app.ran());
  return { result, stop: (why) => end({ stopped: why }) };
};
// Every folder dialog, the project's and each role's documents folder, answers at once.
mkdirSync(join(project, "docs"), { recursive: true });
dialog.showMessageBox = async () => ({ response: 0 });
dialog.showOpenDialog = async (_window, options) => ({ canceled: false, filePaths: [/documents folder/i.test(options.title ?? "") ? join(project, "docs") : project] });
require("../dist/main/main.js");

const failed = [];
const errors = [];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function main() {
  await app.whenReady();
  await sleep(500);
  const window = BrowserWindow.getAllWindows()[0];
  window.webContents.on("console-message", (event) => {
    if (event.level === "error" || event.level === "warning") errors.push(event.message);
  });
  const page = (code) =>
    window.webContents.executeJavaScript(code).catch((error) => {
      failed.push(`page script failed: ${code.slice(0, 200)}`);
      throw error;
    });
  const until = async (code, label, ms = 10_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await page(code)) return;
      await sleep(100);
    }
    failed.push(label);
  };
  const shot = async (name) => writeFileSync(join(out, name), (await window.webContents.capturePage()).toPNG());
  // The chat and the thread panel beside it: replies are in the thread.
  const chat = "(document.getElementById('chat').innerText + document.getElementById('thread-messages').innerText)";
  const send = (text) => page(`document.getElementById('message').value = ${JSON.stringify(text)}; document.getElementById('composer').requestSubmit()`);

  // The tutorial (Issue #37), before any project: the first two cards only, and the tour of the project form.
  const tourOn = "!document.getElementById('tour').hidden";
  const tourCount = "document.getElementById('tour-count').textContent";
  const tourPress = (id) => page(`document.getElementById('tour-${id}').click(); true`);
  const startButton = (id) => `document.querySelector('[data-testid=tutorial-start-${id}]')`;
  await until("!!document.querySelector('[data-testid=tutorial-first-run] button')", "TC-25 with no chat open the notice offers Show me how");
  await page("document.getElementById('tab-tutorial').click(); true");
  await until(`!document.getElementById('page-tutorial').hidden && !${startButton("sign-in")}.disabled && !${startButton("project")}.disabled`, "TC-04 the first two cards are ready with no project");
  if (!(await page(`['talk', 'command', 'cost', 'agents', 'documents'].every((id) => { const b = document.querySelector('[data-testid=tutorial-start-' + id + ']'); b.click(); return b.disabled && b.nextElementSibling.textContent === 'Needs a feature: create one first.'; }) && document.getElementById('tour').hidden`))) failed.push("TC-26 a card that needs a feature is disabled, says why and starts nothing");
  await page("document.getElementById('tutorial-back').click(); true");
  await page("document.querySelector('[data-testid=tutorial-first-run] button').click(); true");
  await until(`${tourOn} && ${tourCount} === 'Step 1 of 2' && document.getElementById('tour-ring').dataset.at === 'new-project'`, "TC-25 Show me how starts the project tour with 2 steps");
  await tourPress("next");
  await until(`${tourCount} === 'Step 2 of 2' && !document.getElementById('project-form').hidden && document.getElementById('tour-next').textContent === 'Done'`, "the second step shows the project form");
  await shot("team-tour-first-run.png");
  await tourPress("next");
  await until(`!${tourOn} && document.getElementById('project-form').hidden && !document.getElementById('page-chat').hidden`, "TC-40 Done puts the form away and stays on the chat");
  await page("teamView.sessionError = 'no session'; drawChat(teamView); true");
  if (await page("!!document.querySelector('#chat button')")) failed.push("TC-26 an error in place of the notice has no Show me how");
  await page("drawTeam().then(() => true)");

  await page("document.getElementById('new-project').click(); document.getElementById('project-name').value = 'Demo'; document.getElementById('project-folder').click()");
  await sleep(300);
  await page("document.getElementById('project-form').requestSubmit()");
  await until("document.querySelectorAll('#roles li').length === 4", "4 roles");

  const usage = "document.getElementById('usage')";
  const lines = (ai) => `document.querySelector('#usage [data-ai=${ai}]').innerText.replace(/\\s+/g, ' ')`;
  await until(`${lines("claude")} === 'Claude 5h 62% weekly 80%' && ${lines("codex")} === 'Codex 5h ? weekly ?' && ${lines("agy")} === 'agy weekly ?'`, "the header shows what is left");
  claudeLeft = 55;

  const typed = (text) => page(`(() => { const box = document.getElementById('message'); box.value = ${JSON.stringify(text)}; box.setSelectionRange(box.value.length, box.value.length); box.dispatchEvent(new Event('input')); })()`);
  const keyDown = (key) => page(`document.getElementById('message').dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', cancelable: true }))`);
  const suggested = "[...document.querySelectorAll('#command-list button')].map((b) => b.textContent).join()";
  await typed("@");
  await until(`${suggested} === '@dev,@design,@qa,@cybersecurity'`, "@ suggests the roles");
  await keyDown("ArrowDown");
  await keyDown("Enter");
  await until("document.getElementById('message').value === '@design ' && document.getElementById('command-list').hidden", "Enter completes the chosen role");
  await typed("@design @q");
  await keyDown("Tab");
  await until("document.getElementById('message').value === '@design @qa '", "a second role is completed");
  await typed("mail me @q");
  await until("document.getElementById('command-list').hidden", "no suggestion in the middle of a message");
  await typed("");

  await page("document.getElementById('menu-thread').click()");
  await until("!document.getElementById('panel-thread').hidden && !document.getElementById('thread-messages').children.length && document.getElementById('thread-form').hidden", "with no thread picked the panel is empty");
  await send("add a button");
  await until("!!document.querySelector('#chat .thread-count')", "the message has a thread");
  await page("document.querySelector('#chat .thread-count').click()");
  await until(`${chat}.includes('Done: the button is there.')`, "design, qa and design again answer");
  const text = await page(chat);
  for (const part of ["Button added.", "codex · gpt-6.3-astra", "<b>add</b>"]) {
    if (!text.includes(part)) failed.push(`chat shows ${part}`);
  }
  if (await page("document.querySelector('#chat b, #thread-messages b') !== null")) failed.push("agent text stays text");
  await shot("team-chat.png");
  await page("[...document.querySelectorAll('#thread-messages a.link')].forEach((a) => a.click()); true");
  await sleep(300);
  if (opened.join() !== "https://example.test/a_b,https://example.test/guide") failed.push(`links open in the browser: ${opened.join()}`);
  if (!(await page("getComputedStyle(document.querySelector('#thread-messages a.link')).color === 'rgb(108, 182, 255)' && !!document.getElementById('chat')"))) failed.push("a link is blue, and the window stays on its page");
  await until(`${lines("claude")}.includes('5h 55%')`, "the header is read again after a run");
  // The AI usage is in the Roles panel.
  await page("document.getElementById('menu-roles').click()");
  await sleep(300);
  window.webContents.focus();
  await page("document.querySelector('#usage [data-ai=claude]').focus()");
  await until("getComputedStyle(document.getElementById('usage-claude')).display === 'block' && document.getElementById('usage-claude').innerText.includes('5h: 55% left')", "focus opens the detail");
  await shot("team-usage.png");
  await page("document.activeElement.blur()");

  await send("@dev wait");
  await until("document.getElementById('bar').innerText.includes('is working')", "running bar");
  await shot("team-running.png");
  await page("[...document.querySelectorAll('#bar button')].find(b => b.textContent === 'Stop').click()");
  await until("document.getElementById('bar').hidden", "Stop ends it");

  // Issue #7: a message to a busy role can cut in, and a role you call joins the chat.
  const bar = "document.getElementById('bar').innerText";
  const press = async (label) => {
    const found = await page(`(() => { const b = [...document.querySelectorAll('#bar button')].find(b => b.textContent === '${label}'); b?.click(); return !!b; })()`);
    if (!found) failed.push(`no ${label} button; bar: ${await page(bar)}`);
  };
  await send("@design first");
  await until(`${bar}.includes('design is working')`, "design runs");
  await send("@design no, second");
  await until(`${bar}.includes('1 waiting for design') && ${bar}.includes('Interrupt')`, "Interrupt is offered");
  await shot("team-interrupt.png");
  await press("Interrupt");
  await until(`${chat}.includes('Interrupted design.') && !${bar}.includes('waiting for design')`, "the waiting message cuts in");
  await press("Stop");
  await until("document.getElementById('bar').hidden", "Stop ends the second one");
  await until("[...document.querySelectorAll('#roles li')][1].innerText.includes('design') && [...document.querySelectorAll('#roles li')][1].innerText.includes('in chat')", "design is listed as a member");

  // Roles work side by side, and picking one shows only what you and it said.
  await send("@design draw the page");
  await send("@qa test the page");
  await until(`${bar}.includes('design is working') && ${bar}.includes('qa is working')`, "two roles work at once");
  await page("[...document.querySelectorAll('#roles button')].find(b => b.innerText.trim().startsWith('qa')).click()");
  await until(`${bar}.includes('Private conversation with qa') && ![...document.querySelectorAll('#chat .entry.you')].some(e => e.innerText.includes('draw the page') || e.innerText.includes('add a button'))`, "the feature's chat is not in qa's private chat");
  await send("only for qa");
  await until(`${chat}.includes('only for qa') && ${bar}.includes('qa is working')`, "qa's private chat takes a message");
  await shot("team-private.png");
  // design, the first tier, is private like the others; the threads it replied in are linked, and the feature's name brings the chat back.
  await page("[...document.querySelectorAll('#roles button')].find(b => b.innerText.trim().startsWith('design')).click()");
  await until(`${bar}.includes('Private conversation with design') && !${chat}.includes('only for qa') && !!document.querySelector('#chat .thread-link')`, "design's private chat links its threads");
  await page("document.querySelector('#chat .thread-link').click()");
  await until(`!${bar}.includes('Private conversation') && ${chat}.includes('draw the page') && ${chat}.includes('add a button') && !${chat}.includes('only for qa')`, "a link opens the thread in the feature's chat");
  await until("[...document.querySelectorAll('#chat .reactions button')].some(b => b.textContent.startsWith('👀') && b.textContent.includes('dev'))", "a role that only looked leaves its eyes");
  if (await page("!!document.querySelector('#chat .entry.agent.in-thread')")) failed.push("replies are only in the thread");
  // A thread opens on the right in place of Roles, and only one of the two is open.
  await page("document.querySelector('#chat .thread-count').click()");
  await until("!document.getElementById('panel-thread').hidden && document.getElementById('panel-roles').hidden && !!document.querySelector('#thread-messages .entry.agent.in-thread')", "a thread opens in the right panel");
  await sleep(600);
  if (!(await page("getComputedStyle(document.getElementById('panel-roles')).display === 'none' && document.getElementById('panel-thread').getBoundingClientRect().width === 440"))) failed.push("only the thread panel is drawn");
  await shot("team-threads.png");
  await page("document.getElementById('menu-roles').click()");
  await until("document.getElementById('panel-thread').hidden && !document.getElementById('panel-roles').hidden", "the menu goes back to Roles");
  // Thread swaps Roles for the thread panel; closing it shows neither.
  const drawn = (id) => `getComputedStyle(document.getElementById('${id}')).display !== 'none'`;
  await page("document.getElementById('menu-thread').click()");
  await until(`${drawn("panel-thread")} && !(${drawn("panel-roles")}) && !!document.querySelector('#thread-messages .entry')`, "Thread replaces Roles and shows a thread");
  await page("document.getElementById('toggle-thread').click()");
  await until("['panel-roles', 'panel-thread'].every((id) => document.getElementById(id).inert) && document.getElementById('view-team').classList.contains('no-right')", "closing hides both");
  await page("document.getElementById('show-right').click()");
  await until(`${drawn("panel-thread")} && !document.getElementById('panel-thread').inert`, "the edge button brings back the thread that was closed");
  await page("document.getElementById('menu-roles').click()");
  // The project's own chat and its documents.
  writeFileSync(join(project, "README.md"), "---\ntitle: Demo guide\nsummary: Where to start\n---\n# Demo\nSee [the plan](docs/plan.md).\n");
  writeFileSync(join(project, "docs", "plan.md"), "# The plan\n");
  await page("[...document.querySelectorAll('.project-channels button')].find(b => b.textContent === 'project chat').click()");
  await until("document.getElementById('channel-name').textContent === '#project chat'", "the project has its own chat");
  await page("[...document.querySelectorAll('.project-channels button')].find(b => b.textContent.includes('Documents')).click()");
  await until("document.getElementById('docs-tree').innerText.includes('Demo guide') && document.getElementById('docs-tree').innerText.includes('The plan') && document.getElementById('docs-page').innerText.includes('Where to start')", "the documents are a tree");
  await page("document.querySelector('#docs-page .doc-link').click()");
  await until("document.querySelector('#docs-page .doc-head').innerText.includes('docs/plan.md')", "a link opens the other document");
  await shot("team-docs.png");
  await page("document.querySelector('#projects .sessions button').click()");
  await until("!document.getElementById('page-chat').hidden && document.getElementById('channel-name').textContent.startsWith('#Feature')", "back to the feature");
  await page("document.querySelector('#chat .thread-count').click(); true");
  if (!(await page("(() => { const who = document.querySelector('.entry.agent .who'); return getComputedStyle(who).color === 'rgb(250, 204, 21)' && getComputedStyle(who.querySelector('.time')).color !== 'rgb(250, 204, 21)'; })()"))) failed.push("a role's name line is yellow and its time is not");
  await press("Stop");
  await until(`!${bar}.includes('design is working') || !${bar}.includes('qa is working')`, "one role stops alone");
  await press("Stop");
  // The message of qa's private chat was waiting, and starts now.
  await until(`${bar}.includes('qa is working') && !${bar}.includes('design is working')`, "the private message runs next");
  await press("Stop");
  await until("document.getElementById('bar').hidden", "both are stopped");

  const agents = "[...[...document.querySelectorAll('#roles li')].find(li => li.innerText.includes('cybersecurity')).querySelectorAll('button')].find(b => b.textContent === 'Agents').click()";
  await page(agents);
  await until("!document.getElementById('editor').hidden", "Agents opens the details");
  await page(agents);
  await until("document.getElementById('editor').hidden", "Agents again closes them");
  await page(agents);
  await until("document.querySelectorAll('#models li').length === 1 && document.getElementById('editor-warning').hidden", "one model is sufficient");
  await until("document.getElementById('docs-folder').textContent === 'Documents: no folder yet' || document.getElementById('docs-folder').textContent === 'Documents: docs/'", "the role's documents folder is shown");
  await page("document.getElementById('docs-browse').click(); true");
  await until("document.getElementById('docs-folder').textContent === 'Documents: docs/' && document.getElementById('docs-error').textContent === ''", "Browse picks the documents folder");
  await until("document.querySelector('#models li').innerText.startsWith('Primary: ') && document.querySelector('#models li').innerText.includes('in use')", "the first agent is the primary, in use");
  await page("{ const e = document.getElementById('model-cli'); e.value = 'opencode-claude'; e.dispatchEvent(new Event('change')); } true");
  await until("[...document.querySelectorAll('#model-names option')].map(o => o.value).join() === 'anthropic/claude-fable-5-2,anthropic/claude-sonnet-5-5,anthropic/claude-opus-5-6,anthropic/claude-haiku-5-5'", "opencode claude lists the four Claude models");
  await page("{ const e = document.getElementById('model-cli'); e.value = 'opencode-openai'; e.dispatchEvent(new Event('change')); } true");
  await until("[...document.querySelectorAll('#model-names option')].map(o => o.value).join() === 'openai/gpt-6.3-astra,openai/gpt-6.2-sol,openai/gpt-6-luna'", "opencode openai lists the three OpenAI models");
  await page("{ const e = document.getElementById('model-cli'); e.value = 'opencode-go'; e.dispatchEvent(new Event('change')); } true");
  await until("document.querySelectorAll('#model-names option').length === 5", "opencode-go lists its five models");
  await page("document.getElementById('model-name').value = 'glm-5.3-flash'; document.getElementById('model-form').requestSubmit()");
  await until("document.querySelectorAll('#models li')[1]?.innerText.startsWith('Fallback 1: opencode · opencode-go/glm-5.3-flash')", "a second agent is the first fallback");
  await page("{ const e = document.getElementById('model-cli'); e.value = 'agy'; e.dispatchEvent(new Event('change')); } true");
  await until("[...document.querySelectorAll('#model-names option')].map(o => o.value).join() === 'gemini-4-hydrogen,gemini-helium,gemini-9-smoke'", "agy lists its models and those of your plan, without the effort");
  await page("document.getElementById('model-name').value = 'gemini-4-hydrogen-low'; document.getElementById('model-form').requestSubmit()");
  await until("document.querySelectorAll('#models li')[2]?.innerText.startsWith('Fallback 2: agy · gemini-4-hydrogen') && document.querySelectorAll('#models li')[2].innerText.includes('low')", "agy can be an agent of a role");
  await until("[...document.querySelectorAll('#roles li')].every(li => [...li.querySelectorAll('button')].some(b => b.textContent === 'Compact'))", "every role has a Compact button");
  await page("[...document.querySelectorAll('#roles button')].find(b => b.innerText.trim().startsWith('cybersecurity')).click()");
  await until(bar + ".includes('Private conversation with cybersecurity')", "direct chat with a role");
  await press("Show all roles");
  await shot("team-models.png");

  await page("const m = document.getElementById('message'); m.value = '/'; m.dispatchEvent(new Event('input'))");
  // The built-in commands, this run's own /note, and /discuss, which the app adds and has no file.
  const builtIn = Object.keys(require("../dist/main/team/commands.js").DEFAULTS);
  const names = (buttons) => `[...document.querySelectorAll('${buttons}')].map((b) => b.textContent).sort().join()`;
  const typedList = [...builtIn, "note", "discuss"].map((name) => `/${name}`).sort().join();
  await until(`${names("#command-list button")} === '${typedList}'`, `/ lists the commands: ${typedList}`);
  await shot("team-commands.png");
  await send("/issue an idea");
  await until(`${chat}.includes('did not start')`, "a folder without git is named");
  await send("/note");
  const steps = "document.getElementById('steps').innerText";
  await until(`${steps}.includes('Keep it?') && ${steps}.includes('✓ design')`, "step bar waits for you");
  await shot("team-steps.png");
  await page("[...document.querySelectorAll('#steps button')].find(b => b.textContent === 'Keep').click()");
  await until(`${steps}.includes('done')`, "the option ends the command");
  await page("[...document.querySelectorAll('#steps button')].find(b => b.textContent === 'Close').click()");
  await until("document.getElementById('steps').offsetHeight === 0", "Close hides the step bar");

  const click = (id) => page(`document.getElementById('${id}').click()`);
  const type = (text) => page(`document.getElementById('command-text').value = ${JSON.stringify(text)}`);
  const listed = "document.getElementById('command-files').innerText";
  const shown = "document.getElementById('command-error').innerText";
  await click("tab-commands");
  const fileList = [...builtIn, "note"].map((name) => `/${name}`).sort().join();
  await until(`${names("#command-files button")} === '${fileList}'`, `Commands screen lists them: ${fileList}`);
  await click("command-new");
  await type("name: tidy\nabout: Tidy up\nsteps:\n  - {role: tehc-lead, do: x}\n");
  await click("command-save");
  await until(`${shown}.includes('line 4: unknown role')`, "a refused save names the line");
  await shot("team-commands-screen.png");
  await page("window.confirm = () => false; true");
  await click("tab-team");
  await sleep(200);
  if (await page("document.getElementById('view-commands').hidden")) failed.push("leaving unsaved changes asks");
  await type("name: tidy\nabout: Tidy up\nsteps:\n  - {role: dev, do: x}\n");
  await click("command-save");
  await until(`${listed}.includes('/tidy')`, "a new command is saved");
  await click("command-copy");
  await click("command-save");
  await until(`${listed}.includes('/tidy-copy')`, "a copy is saved");
  await page("window.confirm = () => true; true");
  await click("command-delete");
  await until(`!${listed}.includes('/tidy-copy')`, "your own command is deleted");
  await page("[...document.querySelectorAll('#command-files button')].find(b => b.textContent === '/brainstorm').click()");
  await page("const t = document.getElementById('command-text'); t.value = t.value.replace('Several models', 'Many models')");
  await click("command-save");
  await until(`${listed}.includes('changed')`, "a default can be changed");
  await click("command-reset");
  await until(`!${listed}.includes('changed') && document.getElementById('command-text').value.includes('Several models')`, "and reset");

  // Issue #8: an account, its use by a model, and the default models of new features.
  const set = (id, value) => page(`{ const e = document.getElementById('${id}'); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); } true`);
  const submit = (id) => page(`document.getElementById('${id}').requestSubmit()`);
  await click("tab-general");
  await until("document.getElementById('accounts').innerText.includes('No accounts')", "no accounts says so");
  await set("account-name", "work");
  await set("account-cli", "claude");
  await set("account-key", "sk-smoke-0123456789");
  await submit("account-form");
  await until("document.getElementById('accounts').innerText.includes('work')", "the account is listed");
  if (await page("document.body.innerHTML.includes('sk-smoke') || document.getElementById('account-key').value !== ''")) failed.push("the key is gone from the window");
  await page("document.querySelector('#role-menu button[data-role=dev]').click(); true");
  await set("defaults-cli", "claude");
  await until("document.querySelector('#defaults-names option')?.value === 'claude-fable-5-2'", "claude models are suggested");
  await set("defaults-name", "claude-haiku-5-5");
  await page("{ const a = document.getElementById('defaults-account'); a.value = a.options[1].value; } true");
  await submit("defaults-form");
  await until("document.getElementById('defaults').innerText.includes('Fallback 1: claude · claude-haiku-5-5 · work')", "a default fallback is added");
  await until("document.querySelectorAll('#own-roles li').length === 4 && document.getElementById('own-roles').innerText.includes('built in')", "Settings lists every role");
  await page("document.querySelector('#settings-menu button[data-page=roles]').click(); true");
  // Sync: a changed skills folder is offered, and replaces only after you confirm.
  writeFileSync(join(skills, "qa", "SKILL.md"), "# qa\nNew rule\n");
  await click("sync");
  await until("document.querySelectorAll('#sync-list li').length === 1 && document.getElementById('sync-list').textContent.includes('+ New rule')", "Sync shows what differs");
  await page("window.confirm = () => true; true");
  await click("sync-apply");
  await until("document.getElementById('sync-panel').hidden", "Sync replaces the ticked role");
  await page("[...document.querySelectorAll('#own-roles li')].find(li => li.innerText.startsWith('qa')).querySelector('button').click(); true");
  const menuWidth = "document.querySelector('#view-settings > aside').getBoundingClientRect().width";
  const before = await page(menuWidth);
  await page("document.querySelector('#view-settings .resizer').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); true");
  await until(`${menuWidth} > ${before}`, "the left menu gets wider");
  await sleep(500);
  await shot("team-settings-role.png");
  // A role's sub-agents: the template, a changed model, and a new one.
  await page("[...document.querySelectorAll('#role-menu button')].find(b => b.textContent === 'dev').click(); true");
  await until("[...document.querySelectorAll('#agent-list [data-part=name]')].map(i => i.value).join() === 'poc,feature,logic'", "dev starts with three sub-agents");
  await page("document.querySelector('#agent-list [data-part=model]').value = 'claude|claude-haiku-5-5'; document.getElementById('agent-add').click(); { const row = document.querySelector('#agent-list li:last-child'); row.querySelector('[data-part=name]').value = 'docs'; row.querySelector('[data-part=when]').value = 'Write the docs'; row.querySelector('[data-part=prompt]').value = 'You write docs.'; } document.getElementById('agent-save').click(); true");
  await until("document.getElementById('agent-note').textContent === 'Saved.' && document.querySelectorAll('#agent-list li').length === 4", "the sub-agents are saved");
  await page("document.getElementById('agent-list').scrollIntoView(); true");
  await sleep(500);
  await shot("team-sub-agents.png");
  await page("[...document.querySelectorAll('#role-menu button')].find(b => b.textContent === 'qa').click(); true");
  await page("document.querySelector('#settings-menu button[data-page=roles]').click(); true");
  await shot("team-settings-roles.png");
  // The Skill index: a skeleton, the table, then install, give to a role and uninstall.
  const rowsText = "document.getElementById('skill-rows').innerText";
  const pressSkill = (label) => page(`[...document.querySelectorAll('#skill-rows button')].find(b => b.textContent === '${label}').click(); true`);
  await page("document.querySelector('#settings-menu button[data-page=skills]').click(); true");
  await until("document.querySelectorAll('#skill-rows .bone').length > 0", "a skeleton shows while the list is read");
  await until(`${rowsText}.includes('Reads PDF files') && ${rowsText}.includes('Not installed')`, "the skills are listed");
  const rows25 = "document.querySelectorAll('#skill-rows tr').length";
  await until(`${rows25} === 25`, "only 25 rows are drawn at first");
  const searchTop = "document.getElementById('skill-search').getBoundingClientRect().top";
  const before25 = await page(searchTop);
  await page("{ const m = document.getElementById('skill-list'); m.scrollTop = m.scrollHeight; } true");
  await until(`${rows25} === 41`, "scrolling to the end draws the rest");
  await until(`${searchTop} === ${before25} && document.querySelector('#view-settings main').scrollTop === 0`, "the search stays where it was while the list scrolls");
  await sleep(500);
  await shot("team-skills-scrolled.png");
  const made = (value) => page(`{ const e = document.getElementById('skill-made'); e.value = '${value}'; e.dispatchEvent(new Event('change')); } true`);
  await made("Codex");
  await until(`${rows25} === 0`, "the Made for filter narrows the list");
  await made("");
  await page("{ const e = document.getElementById('skill-search'); e.value = 'pdf'; e.dispatchEvent(new Event('input')); } true");
  await page("[...document.querySelectorAll('#skill-rows tr')].find(r => r.cells[0].innerText === 'pdf').querySelector('td:last-child button').click(); true");
  await until("document.getElementById('skill-detail').open && !document.getElementById('skill-apply').hidden && document.getElementById('skill-edit').value.includes('# PDF')", "after Install the roles are offered with the text");
  await until("document.getElementById('skill-parameters').innerText.includes('{BASE}: ')", "the parameters are listed with their values");
  await page("{ const e = document.getElementById('skill-edit'); e.value = e.value + 'See {BASE}/notes'; } true");
  await click("skill-save");
  await until("document.getElementById('skill-edited').textContent === 'Your own version' && document.getElementById('skill-edit').value.includes('notes')", "the text can be edited and saved");
  await page("window.confirm = () => true; for (const b of document.querySelectorAll('#skill-roles input')) b.checked = b.value === 'qa' || b.value === 'dev'; document.getElementById('skill-ai').value = 'claude'; document.getElementById('skill-apply').requestSubmit(); true");
  await until(`${rowsText}.includes('qa · claude') && ${rowsText}.includes('dev · claude')`, "each ticked role shows as a tag");
  await page("document.querySelector('#skill-table th button[data-sort=installed]').click(); true");
  await until("document.querySelector('#skill-table th[aria-sort=ascending]').textContent.trim() === 'Status'", "the table sorts by status");
  await sleep(500);
  // A label beside a control sits on its middle line, not at its top.
  const middle = (selector) => `(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('${selector}')); const b = r.getBoundingClientRect(); return b.top + b.height / 2; })()`;
  await until(`Math.abs(${middle("label[for=skill-ai]")} - (() => { const b = document.getElementById('skill-ai').getBoundingClientRect(); return b.top + b.height / 2; })()) <= 2`, "the AI label is centred on its picker");
  await sleep(500);
  await until("document.getElementById('skill-suggestions').innerText.includes('CLAUDE_SKILL_DIR')", "a placeholder of the skill is suggested");
  await page("document.querySelector('#skill-suggestions button').click(); true");
  // Apply saves the list, with no role ticked too.
  await page("window.confirm = () => true; for (const b of document.querySelectorAll('#skill-roles input')) b.checked = false; document.getElementById('skill-apply').requestSubmit(); true");
  await until("document.getElementById('skill-saved').textContent === 'Saved.'", "Apply saves the changes");
  await until("document.querySelectorAll('#skill-pair-rows li').length === 1 && document.querySelector('#skill-pair-rows .pair-value').value === '{BASE}/anthropic/skills/pdf' && document.getElementById('skill-apply-error').textContent === ''", "a replacement is added and saved");
  const centres = "[...document.querySelectorAll('#skill-pair-rows li > *')].map(e => { const b = e.getBoundingClientRect(); return b.top + b.height / 2; })";
  await until(`Math.max(...${centres}) - Math.min(...${centres}) <= 1`, "a replacement's fields and button are level");
  await page("document.getElementById('skill-pair-rows').scrollIntoView({ block: 'center' }); true");
  await sleep(500);
  await shot("team-skill-replace.png");
  await shot("team-skills.png");
  await click("skill-close");
  await shot("team-skills-table.png");
  const status = (value) => page(`{ const e = document.getElementById('skill-status'); e.value = '${value}'; e.dispatchEvent(new Event('change')); } true`);
  await status("not");
  await until(`!${rowsText}.includes('Uninstall')`, "the status filter hides installed skills");
  await status("installed");
  await until(`${rows25} === 1 && ${rowsText}.includes('Uninstall')`, "the status filter shows only installed skills");
  await pressSkill("Uninstall");
  await until(`${rows25} === 0`, "an uninstalled skill leaves the Installed list");
  await status("");
  await until(`${rowsText}.includes('Not installed')`, "a skill is uninstalled");
  await until("document.getElementById('role-skill').value.includes('New rule') && document.getElementById('role-name').readOnly", "a built-in role is edited in place");
  await shot("team-settings.png");
  await click("tab-team");
  await until("document.querySelector('#usage-claude').textContent.includes('API accounts: work')", "the header names the account");

  // The feature list: one row each, "+" beside the project name, and a right-click menu.
  const rows = "document.querySelectorAll('.sessions button')";
  const menu = (row, label) =>
    page(`${rows}[${row}].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 120 })); [...document.querySelectorAll('.menu button')].find((b) => b.textContent === '${label}').click(); true`);
  if (!(await page("document.querySelector('.project-head button')?.textContent === '+'"))) failed.push("+ is beside the project name");
  await menu(0, "Fork");
  await until(`${rows}.length === 2 && ${rows}[1].textContent === 'Feature 1 (fork)' && ${rows}[1].getAttribute('aria-current') === 'true'`, "a fork is made and opened");
  await until("!!document.querySelector('#chat .thread-count')", "the fork has the thread");
  await page("document.querySelector('#chat .thread-count').click(); true");
  await until(`${chat}.includes('Button added.')`, "the fork has the conversation");
  await menu(1, "Rename");
  await page("{ const box = document.querySelector('.feature-rename'); box.value = 'Login page'; box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); } true");
  await until(`${rows}.length === 2 && ${rows}[1].textContent === 'Login page'`, "a feature is renamed");
  await page(`${rows}[1].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 120 })); true`);
  await shot("team-features.png");
  await page("window.confirm = () => true; [...document.querySelectorAll('.menu button')].find((b) => b.textContent === 'Delete').click(); true");
  await until(`${rows}.length === 1 && ${rows}[0].textContent === 'Feature 1'`, "a feature is deleted");

  // The side panels slide out of the window and back, and stay out of the tab order while hidden.
  const edge = (id, side) => `document.getElementById('${id}').getBoundingClientRect().${side}`;
  await click("toggle-projects");
  await until(`${edge("panel-projects", "right")} <= 0 && document.getElementById('panel-projects').inert`, "the projects panel hides");
  await click("menu-roles");
  if (await page("document.getElementById('panel-roles').hidden")) await click("menu-roles");
  await sleep(300);
  await click("toggle-roles");
  await until(`${edge("panel-roles", "left")} >= ${edge("right-menu", "left")} && document.getElementById('menu-roles').getAttribute('aria-expanded') === 'false'`, "the roles panel hides");
  if (!(await page("['show-projects', 'show-right'].every((id) => { const e = document.getElementById(id); return !e.hidden && getComputedStyle(e).opacity < 1 && e.getBoundingClientRect().width > 0; })"))) failed.push("a faint edge button is left for each panel");
  if (!(await page("getComputedStyle(document.getElementById('right-menu')).visibility === 'hidden' && document.getElementById('center').getBoundingClientRect().right === window.innerWidth"))) failed.push("with the right panel closed its menu is gone and the centre has the room");
  await shot("team-panels-hidden.png");
  await click("show-projects");
  await click("show-right");
  await until(`${edge("panel-projects", "left")} === 0 && Math.round(${edge("panel-roles", "right")}) === Math.round(${edge("right-menu", "left")}) && !document.getElementById('panel-roles').inert`, "both panels come back");
  if (!(await page("document.getElementById('show-right').hidden && getComputedStyle(document.getElementById('right-menu')).visibility === 'visible'"))) failed.push("the edge button goes and the right menu is back");
  if (!(await page("getComputedStyle(document.getElementById('view-team')).transitionDuration === '0.2s'"))) failed.push("the slide takes 200ms");
  // One button in the top bar: Settings opens in the centre, between the two panels, and closes again.
  await click("tab-settings");
  await until("!document.querySelector('nav') && document.getElementById('tab-settings').getBoundingClientRect().bottom > window.innerHeight - 30 && !document.getElementById('page-settings').hidden && document.getElementById('page-chat').hidden && document.getElementById('settings-menu').getBoundingClientRect().width > 0", "Settings opens in the centre");
  if (!(await page(`${edge("panel-projects", "left")} === 0 && ${edge("usage", "bottom")} <= window.innerHeight && ${edge("usage", "top")} > ${edge("roles", "bottom")}`))) failed.push("the panels stay, with the AI status at the bottom of Roles");
  await shot("team-settings-centre.png");
  await click("tab-clis");
  await until("!document.getElementById('view-clis').hidden && document.getElementById('view-settings').hidden && document.getElementById('terminal').getBoundingClientRect().width > 200", "CLIs opens in the centre");
  await sleep(200);
  await shot("team-clis-centre.png");
  // The phone layout is for a browser: the window keeps its columns, at its smallest size too.
  const wideSize = window.getSize();
  window.setSize(...window.getMinimumSize());
  await sleep(300);
  if (!(await page("!narrow.matches && getComputedStyle(document.getElementById('menu-projects')).display === 'none' && document.getElementById('center').getBoundingClientRect().left > 200 && !document.getElementById('center').inert"))) failed.push("the window never shows the phone layout");
  window.setSize(...wideSize);
  await sleep(300);
  // Web access: off at first; on, the page answers on this computer and the browser is given its key.
  await click("tab-general");
  await page("document.querySelector('#settings-menu button[data-page=web]').click(); true");
  await until("!document.getElementById('settings-web').hidden && document.getElementById('web-state').textContent === 'Off' && document.getElementById('web-open').hidden", "web access is off at first");
  await sleep(200);
  await shot("web-access.png");
  // This computer: both off at first; each box does what it says and is remembered.
  const { powerSaveBlocker } = require("electron");
  const { readFileSync } = require("node:fs");
  const boxes = "['computer-awake', 'computer-sign-in'].map((id) => document.getElementById(id).checked).join()";
  if ((await page(boxes)) !== "false,false") failed.push("staying awake and opening at sign-in are off at first");
  const holds = [];
  const [hold, drop] = [powerSaveBlocker.start, powerSaveBlocker.stop];
  powerSaveBlocker.start = (kind) => (holds.push(hold.call(powerSaveBlocker, kind)), holds.at(-1));
  await click("computer-awake");
  if (process.platform !== "linux") await click("computer-sign-in");
  await until(`${boxes} === 'true,${process.platform !== "linux"}'`, "both boxes are ticked");
  await sleep(300);
  if (holds.length !== 1 || !powerSaveBlocker.isStarted(holds[0])) failed.push("the computer is held awake");
  if (process.platform === "win32" && !signIn) failed.push("the app opens at sign-in");
  if (!/awake: true/.test(readFileSync(join(process.env.AI_DESKTOP_HOME, "computer.yaml"), "utf8"))) failed.push("staying awake is remembered");
  await shot("this-computer.png");
  await click("computer-awake");
  if (process.platform !== "linux") await click("computer-sign-in");
  await until(`${boxes} === 'false,false'`, "both boxes are cleared");
  await sleep(300);
  if (powerSaveBlocker.isStarted(holds[0]) || signIn) failed.push("both end when their box is cleared");
  [powerSaveBlocker.start, powerSaveBlocker.stop] = [hold, drop];
  await click("web-switch");
  await until("document.getElementById('web-state').textContent === 'On, at http://127.0.0.1:47813/'", "web access is turned on");
  await click("web-open");
  await sleep(300);
  const [, key] = /^http:\/\/127\.0\.0\.1:47813\/#key=([\w-]{43})$/.exec(opened.at(-1)) ?? [];
  if (!key) failed.push("the browser is given the address with its key");
  if (await page(`document.documentElement.outerHTML.includes(${JSON.stringify(key)})`)) failed.push("the window never holds the key");
  const askWeb = (name, given) =>
    fetch(`http://127.0.0.1:47813/call/${name}`, { method: "POST", headers: { Origin: "http://127.0.0.1:47813", "Content-Type": "application/json", "X-Key": given, "X-Page": "11111111-1111-4111-8111-111111111111" }, body: "[]" }).then((r) => r.status);
  const answers = [await askWeb("view", key), await askWeb("view", "wrong"), await askWeb("settings", key)];
  if (answers.join() !== "200,401,403") failed.push(`the web answers the key only, and its list only: ${answers.join()}`);
  await click("web-switch");
  await until("document.getElementById('web-state').textContent === 'Off'", "web access is turned off");
  if (await askWeb("view", key).catch(() => 0)) failed.push("nothing answers after it is turned off");
  await click("tab-settings");
  await until("!document.getElementById('page-chat').hidden && document.getElementById('tab-settings').getAttribute('aria-pressed') === 'false'", "Settings closes back to the chat");
  await page("document.querySelector('.sessions button').click(); true");
  await until("document.querySelectorAll('#roles li').length === 4", "the feature opens again");
  await page("document.querySelector('#roles button').click(); true");
  await sleep(300);
  await shot("team-roles-panel.png");
  if (!(await page("document.getElementById('skills-error').hidden && typeof team.pathForFile === 'function'"))) failed.push("no skills error, and dropped files have a path");

  await tutorial({ window, page, until, shot, click, typed, keyDown, send, tourOn, tourCount, tourPress, startButton });
}

/** The tutorial (Issue #37) in a feature with answers: the page, every tour, and that a tour changes nothing. */
async function tutorial({ window, page, until, shot, click, typed, keyDown, send, tourOn, tourCount, tourPress, startButton }) {
  const TOURS = ["sign-in", "project", "talk", "command", "cost", "agents", "documents"];
  // What a tour may ask of the main process: reads only.
  const READS = ["team-view", "team-docs", "team-read-doc", "team-command-files", "team-settings", "team-agy-models", "status", "folder"];
  const entries = "document.querySelectorAll('#chat .entry, #thread-messages .entry').length";
  const stored = "JSON.stringify([localStorage.getItem('panel-projects'), localStorage.getItem('panel-roles')])";
  const rect = (code) => `(({ left, top, right, bottom }) => ({ left, top, right, bottom }))(${code}.getBoundingClientRect())`;
  // The ring is on the control, 5 px around it and inside the window; the step box is inside the window and clear of the ring.
  const ringOn = (at) => `(() => { const c = document.querySelector('[data-tutorial-target="${at}"]').getBoundingClientRect(), r = document.getElementById('tour-ring').getBoundingClientRect(); const near = (a, b) => Math.abs(a - b) < 2; return near(r.left, Math.max(0, c.left - 5)) && near(r.top, Math.max(0, c.top - 5)) && near(r.right, Math.min(innerWidth, c.right + 5)) && near(r.bottom, Math.min(innerHeight, c.bottom + 5)); })()`;
  const boxClear = "(() => { const b = document.getElementById('tour-box').getBoundingClientRect(), r = document.getElementById('tour-ring').getBoundingClientRect(); return b.left >= 8 && b.top >= 8 && b.right <= innerWidth - 8 && b.bottom <= innerHeight - 8 && (b.right <= r.left || b.left >= r.right || b.bottom <= r.top || b.top >= r.bottom); })()";
  const at = "document.getElementById('tour-ring').dataset.at";
  const start = async (id) => {
    await page("showView('tutorial'); true");
    await until(`!${startButton(id)}.disabled`, `the ${id} card is ready`);
    await page(`${startButton(id)}.click(); true`);
    await until(tourOn, `the ${id} tour starts`);
    await sleep(60);
  };
  const end = async () => {
    await tourPress("end");
    await until(`!${tourOn}`, "End tour ends it");
  };
  // Real input, as the owner's hand gives it: a script's click() still reaches a control that is held.
  const realClick = async ([x, y]) => {
    for (const type of ["mouseDown", "mouseUp"]) window.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: "left", clickCount: 1 });
    await sleep(150);
  };
  const realKey = async (keyCode) => {
    for (const type of ["keyDown", "char", "keyUp"]) window.webContents.sendInputEvent({ type, keyCode });
    await sleep(150);
  };
  const centre = (code) => page(`(() => { const r = ${code}.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  const target = (name) => `document.querySelector('[data-tutorial-target="${name}"]')`;

  // Back in the feature's chat with no role's Agents open, and an answer that says what it cost.
  await page("edit(''); true");
  await page("[...document.querySelectorAll('#bar button')].find((b) => b.textContent === 'Show all roles')?.click(); true");
  await until("!document.getElementById('channel-name').textContent.startsWith('@')", "the feature chat is back");
  await send("@design tutorial tokens");
  await until(`!!${target("reply-tokens")} && !!${target("role-tokens")}`, "TC-45 an answer and its role show their tokens");

  // TC-11: the page opens from the chat, Documents and Settings, and Back returns to the chat.
  for (const from of ["document.getElementById('tutorial-back')", target("documents"), "document.getElementById('tab-settings')"]) {
    await page(`${from}.click(); true`);
    await sleep(150);
    await click("tab-tutorial");
    await until("!document.getElementById('page-tutorial').hidden && document.getElementById('page-chat').hidden && document.getElementById('page-docs').hidden && document.getElementById('page-settings').hidden && document.getElementById('tab-tutorial').getAttribute('aria-pressed') === 'true' && document.getElementById('tab-settings').getAttribute('aria-pressed') === 'false' && document.querySelectorAll('.tutorial-card').length === 7", "TC-11 the Tutorial page opens with seven cards, its button pressed and Settings not");
  }
  await sleep(300);
  await shot("team-tutorial.png");
  await click("tutorial-back");
  // Documents opened the project's own chat: the feature's is opened again.
  await page("document.querySelector('.sessions button').click(); true");
  await until("document.getElementById('channel-name').textContent === '#Feature 1'", "the feature chat is open again");
  await until("document.getElementById('page-tutorial').hidden && !document.getElementById('page-chat').hidden && document.getElementById('tab-tutorial').getAttribute('aria-pressed') === 'false'", "TC-11 Back to chat returns to the chat");

  // TC-12, TC-47: leaving an unsaved command for the tutorial asks first, as leaving it always did.
  await click("tab-settings");
  await click("tab-commands");
  await until("document.getElementById('command-text').value.length > 0", "a command file is open");
  await page("document.getElementById('command-text').value += '\\n# edit'; window.confirm = () => false; true");
  await click("tab-tutorial");
  if (!(await page("document.getElementById('page-tutorial').hidden && document.getElementById('command-text').value.endsWith('# edit')"))) failed.push("TC-12 Cancel stays on the command and keeps the edit");
  await page("window.confirm = () => true; true");
  await click("tab-tutorial");
  if (!(await page("!document.getElementById('page-tutorial').hidden && !document.getElementById('command-text').value.endsWith('# edit')"))) failed.push("TC-47 OK opens the Tutorial page and drops the edit");

  // TC-13: a control's name is on at most one element, and on exactly one for what is always there.
  const always = ["settings", "tab-clis", "cli-list", "new-project", "project-form", "new-feature", "feature-row", "composer", "reply-in-thread", "role-row", "command-steps", "tab-commands", "reply-tokens", "role-tokens", "usage", "agents", "models", "model-form", "documents", "docs-search", "docs-tree"];
  const counts = await page(`Object.fromEntries(${JSON.stringify([...always, "role-gray"])}.map((name) => [name, document.querySelectorAll('[data-tutorial-target="' + name + '"]').length]))`);
  for (const name of always) if (counts[name] !== 1) failed.push(`TC-13 ${name} is on ${counts[name]} elements`);
  if (counts["role-gray"] > 1) failed.push("TC-13 role-gray is on more than one element");

  // TC-13, TC-49: with a second project and two gray roles, each name is still on one element: the open project's, and the first gray role.
  const drawn = await page(`(() => { const view = structuredClone(teamView); view.projects.push({ ...view.projects[0], id: 'second', name: 'Second' }); view.open.roles[1].state = view.open.roles[2].state = 'blocked'; drawProjects(view); drawRoles(view); const n = (name) => document.querySelectorAll('[data-tutorial-target="' + name + '"]').length; const rows = [...document.querySelectorAll('#roles li')]; return { counts: ['new-feature', 'documents', 'feature-row', 'role-row', 'agents', 'role-tokens', 'role-gray'].map(n).join(), project: document.querySelector('[data-tutorial-target=new-feature]').closest('li') === document.querySelector('#projects li'), feature: document.querySelector('[data-tutorial-target=feature-row]').getAttribute('aria-current'), gray: rows.indexOf(document.querySelector('[data-tutorial-target=role-gray]')) === rows.findIndex((row) => row.querySelector('.dot.blocked')) }; })()`);
  if (JSON.stringify(drawn) !== JSON.stringify({ counts: "1,1,1,1,1,1,1", project: true, feature: "true", gray: true })) failed.push(`TC-13, TC-49 with two projects and two gray roles the names are on the open project's controls and the first gray role: ${JSON.stringify(drawn)}`);
  await page("drawTeam().then(() => true)");

  // TC-09, TC-38: every tour to Done, then each ended at its first step. Nothing but reads is asked, nothing stored changes.
  const before = { asked: asked.length, stored: await page(stored), entries: await page(entries), right: await page("document.getElementById('menu-roles').getAttribute('aria-expanded')") };
  const steps = {};
  for (const id of TOURS) {
    await start(id);
    steps[id] = await page(tourCount);
    for (let n = 0; n < 6 && (await page(tourOn)); n++) {
      const name = await page(at);
      await sleep(250);
      if (!(await page(`${ringOn(name)} && ${boxClear} && document.activeElement === document.getElementById('tour-next')`))) failed.push(`TC-15 ${id} step ${n + 1}: the ring is on ${name}, the box is clear of it and focus is on Next`);
      if (id === "agents" && n === 1) await shot("team-tour.png");
      await tourPress("next");
      await sleep(60);
    }
    if (!(await page(`!${tourOn} && !document.getElementById('page-tutorial').hidden && document.getElementById('project-form').hidden && document.getElementById('editor').hidden && document.activeElement === document.getElementById('tab-tutorial')`))) failed.push(`TC-38 Done of ${id} returns to the Tutorial page with nothing left open and focus on its button`);
    await start(id);
    await end();
  }
  const want = { "sign-in": "Step 1 of 3", project: "Step 1 of 4", talk: "Step 1 of 4", command: "Step 1 of 2", cost: "Step 1 of 3", agents: "Step 1 of 3", documents: "Step 1 of 3" };
  if (JSON.stringify(steps) !== JSON.stringify(want)) failed.push(`TC-29, TC-45 the tours have the steps that are there: ${JSON.stringify(steps)}`);
  const writes = asked.slice(before.asked).filter((channel) => !READS.includes(channel));
  if (writes.length) failed.push(`TC-09 a tour asked for more than reads: ${[...new Set(writes)].join()}`);
  if ((await page(stored)) !== before.stored || (await page(entries)) !== before.entries || (await page("document.getElementById('menu-roles').getAttribute('aria-expanded')")) !== before.right) failed.push("TC-09, TC-38 the tours left the stored panels, the chat and the right panel as they were");

  // TC-39, TC-44, TC-48, TC-20: a draft is put aside in a "Try it" step, a role is completed, and nothing is sent.
  await click("tutorial-back");
  await typed("abc");
  await start("talk");
  await tourPress("next");
  await until(`${tourCount} === 'Step 2 of 4' && document.getElementById('message').value === ''`, "TC-44 the message box is empty in a Try it step");
  await page("document.getElementById('message').focus(); true");
  await typed("@d");
  await until("!document.getElementById('command-list').hidden", "TC-19 typing @ shows the roles in the tour");
  await sleep(250);
  if (!(await page(`${boxClear} && document.getElementById('tour-ring').getBoundingClientRect().top <= document.getElementById('command-list').getBoundingClientRect().top`))) failed.push("TC-19 the ring holds the open list and the step box is clear of it");
  await keyDown("Tab");
  await until("document.getElementById('message').value === '@dev '", "TC-48 Tab completes the role in the tour");
  const sent = asked.length;
  await typed("@dev hi");
  window.webContents.focus();
  await realKey("Enter");
  await realClick(await centre("document.querySelector('#composer button')"));
  await end();
  await start("command");
  await page("document.getElementById('message').focus(); true");
  await typed("/note");
  await realKey("Enter");
  if (asked.slice(sent).some((channel) => channel === "team-send" || channel === "team-command") || (await page(entries)) !== before.entries || (await page("!document.getElementById('steps').hidden"))) failed.push("TC-20 Enter and Send in a Try it step send nothing and start no command");

  // TC-43: at the smallest window every row of the list that is in view is on top, not under the dim or the step box.
  const size = window.getContentSize();
  window.setContentSize(900, 560);
  await sleep(400);
  await typed("/");
  await until("document.querySelectorAll('#command-list li').length >= 7", "TC-19 typing / lists the commands in the tour");
  await sleep(250);
  if (!(await page(`${boxClear} && (() => { const list = document.getElementById('command-list'), box = list.getBoundingClientRect(); return [...list.children].every((row) => { const r = row.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; return y < box.top || y > box.bottom || row.contains(document.elementFromPoint(x, y)); }) && [[box.left + 3, box.top + 3], [box.right - 3, box.bottom - 3]].every(([x, y]) => list.contains(document.elementFromPoint(x, y))); })()`))) failed.push("TC-43 at 900 × 560 the list is on top of the dim and clear of the step box");
  await shot("team-tour-try-it.png");
  await end();
  window.setContentSize(...size);
  await sleep(300);
  if (!(await page("document.getElementById('message').value === 'abc'"))) failed.push("TC-39 the draft is back after the tour");
  await typed("");

  // TC-22: a real click and a real Enter on the ringed control do nothing.
  await start("agents");
  const held = asked.length;
  await realClick(await centre(target("agents")));
  if (!(await page(`document.getElementById('editor').hidden && ${tourCount} === 'Step 1 of 3'`))) failed.push("TC-22 a real click on the ringed Agents button opens nothing");
  await end();
  await start("talk");
  for (let n = 0; n < 3; n++) await tourPress("next");
  await until(`${at} === 'role-row'`, "the talk tour reaches the role");
  await sleep(250);
  await realClick(await centre(target("role-row")));
  // TC-32: the row is drawn again while it is ringed, and the ring is on the new one.
  await page("drawRoles(teamView); true");
  await sleep(250);
  if (!(await page(ringOn("role-row")))) failed.push("TC-32 the ring follows a role row that is drawn again");
  await end();
  if (asked.slice(held).some((channel) => !READS.includes(channel)) || (await page("document.getElementById('channel-name').textContent.startsWith('@')"))) failed.push("TC-22 a real click on a ringed control asks nothing and opens no private chat");

  // TC-50, TC-46: the cost tour shows the thread for the answer's count, then the roles, and puts the panel back.
  await start("cost");
  await sleep(300);
  if (!(await page(`!document.getElementById('panel-thread').hidden && document.getElementById('view-team').classList.contains('thread-open') && ${ringOn("reply-tokens")}`))) failed.push("TC-50 step 1 shows the Thread panel with the ring on the answer's tokens");
  // The thread is made short enough to scroll, so the count really moves.
  await page("{ const list = document.getElementById('thread-messages'); list.style.flex = 'none'; list.style.height = '150px'; list.scrollTop = list.scrollHeight; } true");
  await sleep(250);
  const moved = await page(`(() => { const list = document.getElementById('thread-messages'), top = () => ${target("reply-tokens")}.getBoundingClientRect().top, was = top(); list.scrollTop -= 40; return top() - was; })()`);
  if (moved !== 40) failed.push(`TC-46 the thread scrolled by ${moved}, not 40`);
  await sleep(250);
  if (!(await page(ringOn("reply-tokens")))) failed.push("TC-46 the ring follows the count when the thread scrolls");
  await page("{ const list = document.getElementById('thread-messages'); list.style.flex = ''; list.style.height = ''; } true");
  await tourPress("next");
  await sleep(300);
  if (!(await page(`!document.getElementById('panel-roles').hidden && document.getElementById('panel-thread').hidden && ${ringOn("role-tokens")}`))) failed.push("TC-50 step 2 shows the Roles panel with the ring on the role's tokens");
  await end();
  if ((await page(stored)) !== before.stored || (await page("document.getElementById('menu-roles').getAttribute('aria-expanded')")) !== before.right) failed.push("TC-50 the end puts the right panel and what is stored back");

  // TC-51: with the right panels hidden a step slides Roles in, and the ring is on the control when it stops.
  await click("tutorial-back");
  await click("toggle-roles");
  await sleep(300);
  await start("agents");
  await sleep(300);
  if (!(await page(ringOn("agents")))) failed.push("TC-51 the ring is on the control after the panel has slid in");
  await end();
  await sleep(300);
  if (!(await page("document.getElementById('menu-roles').getAttribute('aria-expanded') === 'false' && localStorage.getItem('panel-roles') === 'hidden'"))) failed.push("TC-38 a hidden Roles panel is hidden again after the tour");
  await click("menu-roles");

  // TC-45, TC-30: a command waiting at its question gives the command tour its middle step; closing it moves the tour on.
  await click("tutorial-back");
  await send("/note");
  await until("!document.getElementById('steps').hidden && document.getElementById('steps').innerText.includes('Keep')", "the command waits at its question");
  await start("command");
  if ((await page(tourCount)) !== "Step 1 of 3") failed.push("TC-45 a waiting command gives the command tour 3 steps");
  await tourPress("next");
  await sleep(250);
  if (!(await page(`${at} === 'command-steps' && ${ringOn("command-steps")}`))) failed.push("TC-45 step 2 rings the steps bar");
  await page("[...document.querySelectorAll('#steps button')].find((b) => b.textContent === 'Keep').click(); true");
  await until("document.getElementById('steps').innerText.includes('done')", "the command ends");
  await page("[...document.querySelectorAll('#steps button')].find((b) => b.textContent === 'Close').click(); true");
  await until(`${at} === 'tab-commands' && ${tourCount} === 'Step 2 of 2'`, "TC-30 the tour moves on when its control goes away");
  await end();

  // TC-29: in a feature whose message has no answer yet, "Answers are in a thread" is left out.
  await click("tutorial-back");
  await page("document.querySelector('.project-head button').click(); true");
  await until("document.querySelectorAll('.sessions button').length === 2 && document.querySelectorAll('.sessions button')[1].getAttribute('aria-current') === 'true' && !document.querySelector('#chat .entry.you')", "a new feature opens");
  await send("@dev wait");
  await until("!!document.querySelector('#chat .entry.you .reply')", "the new feature has a message with no answer");
  if (await page(`!!${target("reply-in-thread")}`)) failed.push("TC-29 a message with no reply does not carry the reply step's name");
  await start("talk");
  if ((await page(tourCount)) !== "Step 1 of 3") failed.push(`TC-29 with no reply the talk tour has 3 steps: ${await page(tourCount)}`);
  await end();
  await click("tutorial-back");
  await page("document.querySelector('.sessions button').click(); true");
  await until("document.getElementById('channel-name').textContent === '#Feature 1'", "the first feature is open again");

  // TC-18: Escape ends a tour, and with the projects panel hidden focus goes to what brings it back.
  await click("tutorial-back");
  await click("toggle-projects");
  await sleep(300);
  await page("tutorialHooks.start('sign-in'); true");
  await until(tourOn, "a tour starts with the projects panel hidden");
  await page("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true");
  await until(`!${tourOn} && document.getElementById('panel-projects').inert && document.activeElement === document.getElementById('show-projects')`, "TC-18 Escape ends the tour, the panel is hidden again and focus is on its edge button");
  await click("show-projects");
}

main()
  .catch((error) => failed.push(String(error)))
  .finally(() => {
    console.log(JSON.stringify({ calls, failed, errors, screenshots: out }, null, 2));
    app.exit(failed.length || errors.length ? 1 : 0);
  });
