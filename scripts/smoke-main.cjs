// Runs inside Electron: starts the real app, drives its window, writes what it saw.
// Agent runs are faked, and the app's files go to a throwaway folder, so no model is called.
const { app, BrowserWindow, dialog } = require("electron");
const { execFileSync } = require("node:child_process");
const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const out = process.argv[process.argv.length - 1];
const startPath = process.env.PATH;
const result = { startPath, failed: [], consoleErrors: [] };

const data = join(out, "data");
const skills = join(out, "skills");
const project = join(out, "project");
mkdirSync(project, { recursive: true });
mkdirSync(data, { recursive: true });
const roles = ["pm", "po", "tech-lead", "design-lead", "qa-lead", "cybersecurity", "code-reviewer", "issue-reviewer",
  "dev", "qa", "design", "devops", "design-tester", "junior-dev", "junior-qa", "junior-design"];
for (const role of roles) {
  mkdirSync(join(skills, role), { recursive: true });
  writeFileSync(join(skills, role, "SKILL.md"), `# ${role}\n`);
}
writeFileSync(join(data, "settings.yaml"), `skillsFolder: ${JSON.stringify(skills)}\n`);
process.env.AI_DESKTOP_DATA = data;
require("../dist/main/agents.js").runAgent = () => ({
  done: Promise.resolve({ reply: "Hello from the fake pm.", session: "fake" }),
  stop: async () => {},
});
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] });
require("../dist/main/main.js");

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
// The login and usage checks that follow a Stop are claude children too, so they are not counted.
const childPids = () => {
  try {
    return execFileSync("/usr/bin/pgrep", ["-P", String(process.pid), "-lf", "claude"], { encoding: "utf8" })
      .trim().split("\n").filter((line) => !/Electron|Helper|auth status|\/usage/.test(line)).map((line) => Number.parseInt(line, 10));
  } catch {
    return [];
  }
};

async function main() {
  await app.whenReady();
  await sleep(500);
  const window = BrowserWindow.getAllWindows()[0];
  // A covered window is not repainted, which would freeze the terminal's text and the screenshots.
  window.webContents.setBackgroundThrottling(false);
  window.setAlwaysOnTop(true);
  window.webContents.on("console-message", (event) => {
    if (event.level === "error" || event.level === "warning") result.consoleErrors.push(event.message);
  });
  window.on("close", () => result.failed.push("the window was closed while the test ran"));
  const page = (code) => window.webContents.executeJavaScript(code);
  const until = async (code, label, ms = 45_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await page(code)) return true;
      await sleep(250);
    }
    result.failed.push(label);
    return false;
  };
  const shot = async (name) => writeFileSync(join(out, name), (await window.webContents.capturePage()).toPNG());

  const click = (id) => page(`document.getElementById('${id}').click()`);
  const fill = (id, value) => page(`document.getElementById('${id}').value = ${JSON.stringify(value)}`);
  const submit = (id) => page(`document.getElementById('${id}').requestSubmit()`);
  await click("new-project");
  await fill("project-name", "Smoke");
  await click("project-pick");
  await sleep(500);
  await submit("project-form");
  await until("document.querySelectorAll('#roles li').length === 16", "16 roles");
  await fill("message", "hi");
  await submit("composer");
  await until("document.getElementById('messages').textContent.includes('Hello from the fake pm.')", "pm replies");
  result.reply = await page("document.querySelector('#messages li:last-child .who').textContent");
  await page("[...document.querySelectorAll('#roles button')].find(b => b.textContent.startsWith('dev')).click()");
  await until("document.querySelectorAll('#models li').length === 2", "two models for dev");
  await page("document.querySelector('#models li').focus()");
  await page("document.querySelector('#models li').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))");
  await until("document.querySelector('#models li').textContent.includes('codex')", "arrow key reorders models");
  await fill("add-name", "--bad");
  await submit("add-model");
  await until("!document.getElementById('editor-error').hidden", "a bad model name is refused");
  await shot("team.png");
  await click("tab-accounts");

  await until("document.querySelectorAll('#clis li').length === 4", "four status rows");
  result.statuses = await page(
    "[...document.querySelectorAll('#clis li')].map(li => li.dataset.id + ': ' + li.querySelector('.state').textContent)",
  );
  result.usage = await page(
    "[...document.querySelectorAll('#clis li')].map(li => li.dataset.id + ': ' + li.querySelector('.usage').textContent)",
  );
  // Only a signed-in Claude or Codex has numbers to show.
  for (const id of ["claude", "codex"]) {
    const row = `document.querySelector('li[data-id=${id}]')`;
    if (await page(`${row}.classList.contains('logged-in') && !${row}.querySelector('.usage meter')`)) {
      result.failed.push(`${id} usage is shown`);
    }
  }
  result.noNodeInPage = await page("typeof require === 'undefined' && typeof process === 'undefined'");
  if (!result.noNodeInPage) result.failed.push("page has no Node access");
  await shot("status.png");

  // Open the interactive Claude CLI. Only an arrow key is pressed: nothing is accepted or sent.
  // Never add a screenshot of a sign-in terminal: its output must not be kept.
  await page("[...document.querySelector('li[data-id=claude]').querySelectorAll('button')][0].click()");
  await until("document.querySelector('.xterm-rows').innerText.trim().length > 40", "terminal shows output");
  await sleep(2500);
  result.childrenWhileOpen = childPids().length;
  const screen = "document.querySelector('.xterm-rows').innerText";
  const before = await page(screen);
  window.webContents.focus();
  window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Down" });
  window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Down" });
  await sleep(1500);
  result.keyReachedCli = (await page(screen)) !== before;
  if (!result.keyReachedCli) result.failed.push("a key press reaches the CLI");
  await shot("terminal.png");
  await page("document.getElementById('stop').click()");
  await until("document.getElementById('stop').hidden", "terminal stops", 10_000);
  await sleep(1500);
  result.childrenAfterStop = childPids().length;
  if (result.childrenWhileOpen < 1) result.failed.push("a child process was seen");
  if (result.childrenAfterStop !== 0) result.failed.push("child process gone after Stop");

  // Open it again and quit with it running; smoke.mjs then checks that it is gone.
  await page("[...document.querySelector('li[data-id=claude]').querySelectorAll('button')][0].click()");
  await until("document.querySelector('.xterm-rows').innerText.trim().length > 40", "terminal reopens");
  await sleep(2500);
  result.openAtQuit = childPids();
  if (!result.openAtQuit.length) result.failed.push("a child process was running at quit");
}

main()
  .catch((error) => result.failed.push(String(error.stack ?? error)))
  .finally(() => {
    writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 2));
    app.quit();
  });
