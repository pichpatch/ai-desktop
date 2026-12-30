import { contextBridge, ipcRenderer, webUtils } from "electron";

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
  web: () => ipcRenderer.invoke("web"),
  setWeb: (on) => ipcRenderer.invoke("web-set", on),
  openWeb: () => ipcRenderer.invoke("web-open"),
  computer: () => ipcRenderer.invoke("computer"),
  setComputer: (name, on) => ipcRenderer.invoke("computer-set", name, on),
};

const team: TeamApi = {
  view: () => ipcRenderer.invoke("team-view"),
  pickProjectFolder: () => ipcRenderer.invoke("team-pick-folder"),
  createProject: (name, brief) => ipcRenderer.invoke("team-create-project", name, brief),
  createSession: (project) => ipcRenderer.invoke("team-create-session", project),
  openSession: (project, session) => ipcRenderer.invoke("team-open-session", project, session),
  renameSession: (project, session, name) => ipcRenderer.invoke("team-rename-session", project, session, name),
  deleteSession: (project, session) => ipcRenderer.invoke("team-delete-session", project, session),
  forkSession: (project, session) => ipcRenderer.invoke("team-fork-session", project, session),
  send: (text, thread, at) => ipcRenderer.invoke("team-send", text, thread, at),
  react: (entry, emoji) => ipcRenderer.invoke("team-react", entry, emoji),
  docs: () => ipcRenderer.invoke("team-docs"),
  readDoc: (path) => ipcRenderer.invoke("team-read-doc", path),
  act: (action, role) => ipcRenderer.invoke("team-act", action, role),
  command: (action) => ipcRenderer.invoke("team-command", action),
  commandFiles: () => ipcRenderer.invoke("team-command-files"),
  saveCommand: (text, opened) => ipcRenderer.invoke("team-save-command", text, opened),
  removeCommand: (name) => ipcRenderer.invoke("team-remove-command", name),
  setModels: (role, models) => ipcRenderer.invoke("team-set-models", role, models),
  chooseSkillsFolder: () => ipcRenderer.invoke("team-skills-folder"),
  // Only a file you dropped has a path; anything else gives "".
  pathForFile: (file) => webUtils.getPathForFile(file),
  settings: () => ipcRenderer.invoke("team-settings"),
  addAccount: (name, cli, key, provider) => ipcRenderer.invoke("team-add-account", name, cli, key, provider),
  removeAccount: (id) => ipcRenderer.invoke("team-remove-account", id),
  setDefaultModels: (role, models) => ipcRenderer.invoke("team-default-models", role, models),
  saveRole: (name, skill, docs, editing) => ipcRenderer.invoke("team-save-role", name, skill, docs, editing),
  setSubAgents: (role, list) => ipcRenderer.invoke("team-sub-agents", role, list),
  syncChanges: () => ipcRenderer.invoke("team-sync-changes"),
  sync: (roles) => ipcRenderer.invoke("team-sync", roles),
  browseDocs: (role) => ipcRenderer.invoke("team-browse-docs", role),
  removeRole: (name) => ipcRenderer.invoke("team-remove-role", name),
  catalog: (refresh) => ipcRenderer.invoke("team-catalog", refresh),
  skillPreview: (id) => ipcRenderer.invoke("team-skill-preview", id),
  installSkill: (id, commit) => ipcRenderer.invoke("team-skill-install", id, commit),
  uninstallSkill: (id) => ipcRenderer.invoke("team-skill-uninstall", id),
  editSkill: (id, text) => ipcRenderer.invoke("team-skill-edit", id, text),
  replaceInSkill: (id, list) => ipcRenderer.invoke("team-skill-replace", id, list),
  applySkill: (id, role, ai, on) => ipcRenderer.invoke("team-skill-apply", id, role, ai, on),
  agyModels: () => ipcRenderer.invoke("team-agy-models"),
  onRunEnded: (listener) => {
    ipcRenderer.on("team-run-ended", () => listener());
  },
  onChanged: (listener) => {
    ipcRenderer.on("team-changed", () => listener());
  },
  onLive: (listener) => {
    ipcRenderer.on("team-live", (_event, runs) => listener(runs));
  },
};

contextBridge.exposeInMainWorld("desktop", api);
contextBridge.exposeInMainWorld("team", team);
