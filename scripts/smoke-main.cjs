// Runs inside Electron: starts the real app, drives its window, writes what it saw.
const { app, BrowserWindow } = require("electron");
const { execFileSync } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");

const out = process.argv[process.argv.length - 1];
// The smoke test never touches your own projects.
process.env.AI_DESKTOP_HOME = join(out, "app-home");
const startPath = process.env.PATH;
const result = { startPath, failed: [], consoleErrors: [] };
require("../dist/main/main.js");

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
// The login and usage checks that follow a Stop are claude children too, so they are not counted.
const childPids = () => {
  try {
    if (process.platform === "win32") {
      const list = `Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid} and Name='claude.exe'" | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }`;
      return execFileSync("powershell.exe", ["-NoProfile", "-Command", list], { encoding: "utf8", windowsHide: true })
        .split(/\r?\n/).filter((line) => line && !/auth status|\/usage/.test(line)).map((line) => Number.parseInt(line, 10));
    }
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
  window.webContents.on("console-message", (event) => {
    if (event.level === "error" || event.level === "warning") result.consoleErrors.push(event.message);
  });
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

  await page("document.getElementById('tab-clis').click()");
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
  const opened = childPids();
  result.childrenWhileOpen = opened.length;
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
  // The ones that were open, by number: Windows gives no command line for a login check that is just ending.
  result.childrenAfterStop = childPids().filter((pid) => opened.includes(pid)).length;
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
  .catch((error) => result.failed.push(String(error)))
  .finally(() => {
    writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 2));
    app.quit();
  });
