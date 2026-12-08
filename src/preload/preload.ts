import { contextBridge, ipcRenderer } from "electron";

const api: DesktopApi = {
  status: () => ipcRenderer.invoke("status"),
  claudeUsage: () => ipcRenderer.invoke("claude-usage"),
  openSite: (id) => ipcRenderer.invoke("open-site", id),
  folder: () => ipcRenderer.invoke("folder"),
  chooseFolder: () => ipcRenderer.invoke("choose-folder"),
  start: (id, action, cols, rows) => ipcRenderer.invoke("terminal-start", id, action, cols, rows),
  input: (n, data) => ipcRenderer.send("terminal-input", n, data),
  resize: (n, cols, rows) => ipcRenderer.send("terminal-resize", n, cols, rows),
  stop: (n) => ipcRenderer.send("terminal-stop", n),
  onData: (listener) => {
    ipcRenderer.on("terminal-data", (_event, n: number, data: string) => listener(n, data));
  },
  onExit: (listener) => {
    ipcRenderer.on("terminal-exit", (_event, n: number, code: number) => listener(n, code));
  },
};

contextBridge.exposeInMainWorld("desktop", api);
