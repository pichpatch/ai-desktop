// Drives the built Team view with stand-in CLIs: no model, quota or real project is used.
// Run: pnpm smoke:team [output folder]
const { app, BrowserWindow, dialog, safeStorage } = require("electron");
const { mkdirSync, mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const out = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "ai-desktop-team-smoke-"));
const project = join(out, "project");
const skills = join(out, "skills-source");
mkdirSync(project, { recursive: true });
process.env.AI_DESKTOP_HOME = join(out, "app-home");

// A minimal skills folder, so the run does not depend on yours.
const { ROLES } = require("../dist/main/team/roles.js");
for (const role of ROLES) {
  const folder = join(skills, role === "cyber-security" ? "cybersecurity" : role);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "SKILL.md"), `# ${role}\n`);
}
mkdirSync(process.env.AI_DESKTOP_HOME, { recursive: true });
writeFileSync(join(process.env.AI_DESKTOP_HOME, "settings.yaml"), `skillsFolder: ${JSON.stringify(skills)}\n`);
// A command of your own that needs no GitHub: one role, then a question with a button.
mkdirSync(join(process.env.AI_DESKTOP_HOME, "commands"), { recursive: true });
writeFileSync(
  join(process.env.AI_DESKTOP_HOME, "commands", "note.yaml"),
  "name: note\nabout: Write a note\nsteps:\n  - {role: po, do: write a note}\n  - ask: Keep it?\n    options: [{label: Keep, then: stop}]\n",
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
    usage: { windows: id === "claude" ? [{ label: "5h", leftPercent: claudeLeft }] : [], note: "" },
    ...(id === "claude" ? { left: claudeLeft } : {}),
  }));
require("../dist/main/team/app.js").TeamApp.prototype.agyModels = async () => ["gemini-4-hydrogen-low"];
require("../dist/main/team/app.js").TeamApp.prototype.ready = async () => ({ ok: true, why: "" });
const calls = [];
require("../dist/main/team/app.js").TeamApp.prototype.run = function (spec, onUpdate) {
  const app = this;
  // A command's calls answer at once and are not counted.
  if (spec.prompt.includes("Command /")) return { result: Promise.resolve({ reply: "Written." }), stop: () => {} };
  calls.push(`${spec.role}:${spec.choice.cli}`);
  let end;
  const result = new Promise((done) => (end = done));
  if (spec.role === "pm") setTimeout(() => end({ reply: calls.length === 1 ? "I will ask dev.\n\n@dev: <b>add</b> a button" : "Done: the button is there.", sessionId: "a" }), 200);
  else if (spec.choice.cli === "claude") setTimeout(() => { onUpdate({ command: "pnpm test" }); end({ limit: {} }); }, 200);
  else if (calls.length < 5) setTimeout(() => end({ reply: "Button added.", sessionId: "b" }), 200);
  // Any later call stays running until it is stopped.
  void result.then(() => app.ran());
  return { result, stop: (why) => end({ stopped: why }) };
};
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] });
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
  const page = (code) => window.webContents.executeJavaScript(code);
  const until = async (code, label, ms = 10_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await page(code)) return;
      await sleep(100);
    }
    failed.push(label);
  };
  const shot = async (name) => writeFileSync(join(out, name), (await window.webContents.capturePage()).toPNG());
  const chat = "document.getElementById('chat').innerText";
  const send = (text) => page(`document.getElementById('message').value = ${JSON.stringify(text)}; document.getElementById('composer').requestSubmit()`);

  await page("document.getElementById('new-project').click(); document.getElementById('project-name').value = 'Demo'; document.getElementById('project-folder').click()");
  await sleep(300);
  await page("document.getElementById('project-form').requestSubmit()");
  await until("document.querySelectorAll('#roles li').length === 16", "16 roles");

  const usage = "document.getElementById('usage')";
  await until(`${usage}.innerText.includes('Claude 62%') && ${usage}.innerText.includes('agy ?')`, "the header shows what is left");
  claudeLeft = 55;

  await send("add a button");
  await until(`${chat}.includes('Done: the button is there.')`, "pm, dev and pm again answer");
  const text = await page(chat);
  for (const part of ["reached its limit", "dev is now using codex", "codex · gpt-6.2-astra", "<b>add</b>"]) {
    if (!text.includes(part)) failed.push(`chat shows ${part}`);
  }
  if (await page("document.querySelector('#chat b') !== null")) failed.push("agent text stays text");
  await shot("team-chat.png");
  await until(`${usage}.innerText.includes('Claude 55%')`, "the header is read again after a run");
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

  // Issue #7: a message to a busy role can cut in, and a lead you call joins the chat.
  const bar = "document.getElementById('bar').innerText";
  const press = (label) => page(`[...document.querySelectorAll('#bar button')].find(b => b.textContent === '${label}').click()`);
  await send("@tech-lead first");
  await until(`${bar}.includes('tech-lead is working')`, "tech-lead runs");
  await send("@tech-lead no, second");
  await until(`${bar}.includes('1 waiting for tech-lead') && ${bar}.includes('Interrupt')`, "Interrupt is offered");
  await shot("team-interrupt.png");
  await press("Interrupt");
  await until(`${chat}.includes('Interrupted tech-lead.') && !${bar}.includes('waiting for tech-lead')`, "the waiting message cuts in");
  await press("Stop");
  await until("document.getElementById('bar').hidden", "Stop ends the second one");
  await until("[...document.querySelectorAll('#roles li')][1].innerText.includes('tech-lead') && [...document.querySelectorAll('#roles li')][1].innerText.includes('in chat')", "tech-lead is listed as a member");

  await page("[...document.querySelectorAll('#roles button')].find(b => b.innerText.includes('code-reviewer')).click()");
  await until("document.querySelectorAll('#models li').length === 2", "model list");
  await page("document.querySelector('#models li').focus()");
  window.webContents.focus();
  window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Down" });
  window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Down" });
  await until("document.querySelector('#models li').innerText.includes('gpt-6.2-astra')", "down key reorders");
  await page("document.querySelector('#models li button').click()");
  await until("document.querySelectorAll('#models li').length === 1 && !document.getElementById('editor-warning').hidden", "warning under 2 models");
  await shot("team-models.png");

  await page("const m = document.getElementById('message'); m.value = '/'; m.dispatchEvent(new Event('input'))");
  await until("document.querySelectorAll('#command-list li').length === 8", "/ lists the commands");
  await shot("team-commands.png");
  await send("/issue an idea");
  await until(`${chat}.includes('did not start')`, "a folder without git is named");
  await send("/note");
  const steps = "document.getElementById('steps').innerText";
  await until(`${steps}.includes('Keep it?') && ${steps}.includes('✓ po')`, "step bar waits for you");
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
  await until("document.querySelectorAll('#command-files li').length === 7", "Commands screen lists them");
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
  await click("tab-settings");
  await until("document.getElementById('accounts').innerText.includes('No accounts')", "no accounts says so");
  await set("account-name", "work");
  await set("account-cli", "agy");
  await set("account-key", "sk-smoke-0123456789");
  await submit("account-form");
  await until("document.getElementById('accounts').innerText.includes('work') && document.getElementById('accounts').innerText.includes('untested')", "the account is listed");
  if (await page("document.body.innerHTML.includes('sk-smoke') || document.getElementById('account-key').value !== ''")) failed.push("the key is gone from the window");
  await set("defaults-cli", "agy");
  await until("document.querySelector('#defaults-names option')?.value === 'gemini-4-hydrogen-low'", "agy models are suggested");
  await set("defaults-name", "gemini-4-hydrogen-low");
  await page("{ const a = document.getElementById('defaults-account'); a.value = a.options[1].value; } true");
  await submit("defaults-form");
  await until("document.getElementById('defaults').innerText.includes('gemini-4-hydrogen-low · work')", "a default model is added");
  await shot("team-settings.png");
  await click("tab-team");
  await until("document.querySelector('#usage-agy').textContent.includes('API accounts: work')", "the header names the account");
}

main()
  .catch((error) => failed.push(String(error)))
  .finally(() => {
    console.log(JSON.stringify({ calls, failed, errors, screenshots: out }, null, 2));
    app.exit(failed.length || errors.length ? 1 : 0);
  });
