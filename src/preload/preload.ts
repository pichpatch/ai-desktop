import { contextBridge, ipcRenderer } from "electron";

const api: DesktopApi = {
  status: () => ipcRenderer.invoke("status"),
  openSite: (id) => ipcRenderer.invoke("open-site", id),
  folder: () => ipcRenderer.invoke("folder"),
  chooseFolder: () => ipcRenderer.invoke("choose-folder"),
  usageKey: (key) => ipcRenderer.invoke("usage-key", key),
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

const team: TeamApi = {
  view: () => ipcRenderer.invoke("team-view"),
  pickProjectFolder: () => ipcRenderer.invoke("team-pick-folder"),
  createProject: (name, brief) => ipcRenderer.invoke("team-create-project", name, brief),
  createSession: (project) => ipcRenderer.invoke("team-create-session", project),
  openSession: (project, session) => ipcRenderer.invoke("team-open-session", project, session),
  send: (text) => ipcRenderer.invoke("team-send", text),
  act: (action, role) => ipcRenderer.invoke("team-act", action, role),
  command: (action) => ipcRenderer.invoke("team-command", action),
  commandFiles: () => ipcRenderer.invoke("team-command-files"),
  saveCommand: (text, opened) => ipcRenderer.invoke("team-save-command", text, opened),
  removeCommand: (name) => ipcRenderer.invoke("team-remove-command", name),
  setModels: (role, models) => ipcRenderer.invoke("team-set-models", role, models),
  chooseSkillsFolder: () => ipcRenderer.invoke("team-skills-folder"),
  settings: () => ipcRenderer.invoke("team-settings"),
  addAccount: (name, cli, key, provider) => ipcRenderer.invoke("team-add-account", name, cli, key, provider),
  removeAccount: (id) => ipcRenderer.invoke("team-remove-account", id),
  setDefaultModels: (role, models) => ipcRenderer.invoke("team-default-models", role, models),
  setPluginShown: (key, shown) => ipcRenderer.invoke("team-plugin", key, shown),
  agyModels: () => ipcRenderer.invoke("team-agy-models"),
  onRunEnded: (listener) => {
    ipcRenderer.on("team-run-ended", () => listener());
  },
  onChanged: (listener) => {
    ipcRenderer.on("team-changed", () => listener());
  },
};

contextBridge.exposeInMainWorld("desktop", api);
contextBridge.exposeInMainWorld("team", team);
