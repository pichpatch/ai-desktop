import { app, BrowserWindow, dialog, ipcMain, session, shell, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { findCli } from "./clis";
import { allStatuses } from "./status";
import { resizeTerminal, startTerminal, stopTerminal, writeTerminal } from "./terminal";

const PAGE = join(__dirname, "../renderer/index.html");
const PAGE_URL = pathToFileURL(PAGE).href;

let window: BrowserWindow | undefined;
let folder = homedir();

// Only our own page may talk to the main process.
function check(event: IpcMainEvent | IpcMainInvokeEvent): void {
  if (!window || event.sender !== window.webContents || event.senderFrame?.url !== PAGE_URL) {
    throw new Error("Message from an unexpected page");
  }
}

function send(channel: string, ...args: unknown[]): void {
  if (window && !window.isDestroyed()) window.webContents.send(channel, ...args);
}

function createWindow(): void {
  window = new BrowserWindow({
    width: 1100,
    height: 720,
    title: "AI Desktop",
    backgroundColor: "#14161a",
    webPreferences: {
      preload: join(__dirname, "../preload/preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.on("closed", () => {
    stopTerminal();
    window = undefined;
  });
  void window.loadFile(PAGE);
}

function register(): void {
  ipcMain.handle("status", (event) => {
    check(event);
    return allStatuses();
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
    return startTerminal(id, action, folder, cols, rows, {
      data: (n, data) => send("terminal-data", n, data),
      exit: (n, code) => send("terminal-exit", n, code),
    });
  });
  ipcMain.on("terminal-input", (event, n, data) => {
    check(event);
    writeTerminal(n, data);
  });
  ipcMain.on("terminal-resize", (event, n, cols, rows) => {
    check(event);
    resizeTerminal(n, cols, rows);
  });
  ipcMain.on("terminal-stop", (event, n) => {
    check(event);
    stopTerminal(typeof n === "number" ? n : -1);
  });
}

void app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
  register();
  createWindow();
  app.on("activate", () => {
    if (!window) createWindow();
  });
});

app.on("before-quit", () => stopTerminal());
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
