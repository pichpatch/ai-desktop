import { app, BrowserWindow, dialog, ipcMain, Menu, powerSaveBlocker, safeStorage, session, shell } from "electron";
import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { findCli } from "./clis";
import { Computer } from "./computer";
import { OpencodeUsage } from "./opencode-usage";
import { isOwnPage, webAddress } from "./page";
import { allStatuses } from "./status";
import type { TeamApp } from "./team/app";
import { registerTeam } from "./team/ipc";
import { stopUsage } from "./usage";
import { WebSwitch } from "./web/switch";
import { hasTerminal, resizeTerminal, startTerminal, stopAllTerminals, stopTerminal, writeTerminal } from "./terminal";

const PAGE = join(__dirname, "../renderer/index.html");

let window: BrowserWindow | undefined;
let folder = homedir();
let quitting = false;
let team: TeamApp | undefined;
let web: WebSwitch | undefined;

/** Only our own page may talk to the main process. Checked by: pnpm smoke; isOwnPage in test/main.test.ts */
function allowed(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return !!window && event.sender === window.webContents && isOwnPage(event.senderFrame?.url, PAGE);
}

/** Refuses a request from anywhere else; the caller gets the error. Checked by: pnpm smoke. */
function check(event: IpcMainInvokeEvent): void {
  if (!allowed(event)) throw new Error("Message from an unexpected page");
}

/** Sends a message to the window, if it is still there. Checked by: pnpm smoke. */
function send(channel: string, ...args: unknown[]): void {
  if (window && !window.isDestroyed()) window.webContents.send(channel, ...args);
}

/**
 * Opens the one window: sandboxed, no Node access, no navigation, no developer tools.
 * Side effect: closing it or a page crash stops the terminal. Checked by: pnpm smoke.
 */
function createWindow(): void {
  window = new BrowserWindow({
    // Wide enough for both side panels with room for the chat between them.
    width: 1360,
    height: 840,
    minWidth: 900,
    minHeight: 560,
    title: "AI Desktop",
    backgroundColor: "#14161a",
    webPreferences: {
      preload: join(__dirname, "../preload/preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      devTools: false,
    },
  });
  // The window never leaves its page: a web link you click opens in your own browser.
  const browse = (url: string) => {
    const address = webAddress(url);
    if (address) void shell.openExternal(address);
  };
  window.webContents.setWindowOpenHandler(({ url }) => {
    browse(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event) => {
    event.preventDefault();
    browse(event.url);
  });
  window.webContents.on("render-process-gone", () => void stopTerminal());
  window.on("closed", () => {
    void stopTerminal();
    window = undefined;
  });
  void window.loadFile(PAGE);
}

/** The two settings of this computer, on the real system. Checked by: pnpm smoke:team. */
function thisComputer(folder: string): Computer {
  const program = { path: process.execPath, args: app.isPackaged ? [] : [app.getAppPath()] };
  return new Computer(folder, {
    platform: process.platform,
    home: app.getPath("home"),
    program,
    stayAwake: () => {
      // The screen may still turn off.
      const hold = powerSaveBlocker.start("prevent-app-suspension");
      return () => void powerSaveBlocker.stop(hold);
    },
    signIn: {
      get: () => {
        const { openAtLogin, executableWillLaunchAtLogin } = app.getLoginItemSettings(program);
        return { listed: openAtLogin, allowed: executableWillLaunchAtLogin };
      },
      set: (on) => app.setLoginItemSettings({ ...program, openAtLogin: on, enabled: on }),
    },
  });
}

/** Connects the window's requests to the main process. Checked by: pnpm smoke. */
function register(): void {
  const changed = () => {
    send("team-changed");
    web?.changed();
  };
  const ran = () => {
    send("team-run-ended");
    web?.ran();
  };
  team = registerTeam(check, () => window, changed, ran, () => web?.live(), () => !!web?.watched);
  const home = process.env.AI_DESKTOP_HOME || join(homedir(), ".ai-desktop");
  const opencode = new OpencodeUsage(join(home, "opencode-usage-key"), safeStorage);
  ipcMain.handle("usage-key", (event, key) => {
    check(event);
    if (key !== "") return opencode.save(key);
    opencode.forget();
    return "";
  });
  const status = async () => {
    // A check started now would start programs that nothing ends.
    if (quitting) throw new Error("The app is quitting");
    return allStatuses(undefined, () => opencode.read());
  };
  ipcMain.handle("status", (event) => {
    check(event);
    return status();
  });
  const browser = (web = new WebSwitch(team, home, dirname(PAGE), status));
  void browser.resume();
  ipcMain.handle("web", (event) => {
    check(event);
    return browser.view();
  });
  ipcMain.handle("web-set", (event, on) => {
    check(event);
    return browser.set(on === true);
  });
  ipcMain.handle("web-open", async (event) => {
    check(event);
    if (browser.link) await shell.openExternal(browser.link);
  });
  const computer = thisComputer(home);
  computer.resume();
  ipcMain.handle("computer", (event) => {
    check(event);
    return computer.view();
  });
  ipcMain.handle("computer-set", (event, name, on) => {
    check(event);
    return computer.set(name, on === true);
  });
  ipcMain.handle("open-site", (event, id) => {
    check(event);
    return shell.openExternal(findCli(id).site);
  });
  ipcMain.handle("folder", (event) => {
    check(event);
    return folder;
  });
  ipcMain.handle("choose-folder", async (event) => {
    check(event);
    const picked = await dialog.showOpenDialog(window!, { defaultPath: folder, properties: ["openDirectory"] });
    if (!picked.canceled && picked.filePaths[0]) folder = picked.filePaths[0];
    return folder;
  });
  ipcMain.handle("terminal-start", (event, id, action, cols, rows) => {
    check(event);
    // A terminal started now would not be waited for.
    if (quitting) throw new Error("The app is quitting");
    return startTerminal(id, action, folder, cols, rows, {
      data: (n, data) => send("terminal-data", n, data),
      exit: (n, code) => send("terminal-exit", n, code),
    });
  });
  // One-way messages are ignored quietly: an error here would stop the main process.
  ipcMain.on("terminal-input", (event, n, data) => {
    if (allowed(event)) writeTerminal(n, data);
  });
  ipcMain.on("terminal-resize", (event, n, cols, rows) => {
    if (allowed(event)) resizeTerminal(n, cols, rows);
  });
  ipcMain.on("terminal-stop", (event, n) => {
    if (allowed(event) && typeof n === "number") void stopTerminal(n);
  });
}

// A second copy would write the same files. macOS keeps one copy of an installed app, but not of one
// that opened at sign-in and is started again with pnpm start. The smoke runs have a folder of their own.
const only = (process.platform === "darwin" && !!process.env.AI_DESKTOP_HOME) || app.requestSingleInstanceLock();
if (!only) app.quit();
app.on("second-instance", () => {
  if (!window && app.isReady()) createWindow();
  if (process.platform === "darwin") app.focus({ steal: true });
  if (window?.isMinimized()) window.restore();
  window?.focus();
});
// Windows shows notifications only for a named app; the same name as in electron-builder.yml.
if (process.platform === "win32") app.setAppUserModelId("com.pichpatch.ai-desktop");

void app.whenReady().then(() => {
  if (!only) return;
  // No Reload (it would leave the CLI running unseen). Edit is needed for copy and paste.
  const first = { role: process.platform === "darwin" ? "appMenu" : "fileMenu" } as const;
  Menu.setApplicationMenu(Menu.buildFromTemplate([first, { role: "editMenu" }, { role: "windowMenu" }]));
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  register();
  createWindow();
  app.on("activate", () => {
    if (!window) createWindow();
  });
});

// Wait for the CLIs to end before quitting, so that none is left running.
app.on("before-quit", (event) => {
  const again = quitting;
  quitting = true;
  stopUsage();
  void web?.stop();
  team?.shutdown();
  if (again || !hasTerminal()) return;
  event.preventDefault();
  void stopAllTerminals().finally(() => app.quit());
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
