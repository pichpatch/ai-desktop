import { contextBridge, ipcRenderer } from "electron";

const team: TeamApi = {
  state: () => ipcRenderer.invoke("team-state"),
  chooseDirectory: () => ipcRenderer.invoke("team-choose-directory"),
  chooseSkills: () => ipcRenderer.invoke("team-choose-skills"),
  createProject: (name, directory, brief) => ipcRenderer.invoke("team-create-project", name, directory, brief),
  createSession: (project) => ipcRenderer.invoke("team-create-session", project),
  session: (project, session) => ipcRenderer.invoke("team-session", project, session),
  send: (project, session, text) => ipcRenderer.invoke("team-send", project, session, text),
  answer: (project, session, answer) => ipcRenderer.invoke("team-answer", project, session, answer),
  stop: (project, session) => ipcRenderer.invoke("team-stop", project, session),
  switchModel: (project, session) => ipcRenderer.invoke("team-switch", project, session),
  setModels: (project, session, role, models) => ipcRenderer.invoke("team-set-models", project, session, role, models),
  refresh: () => ipcRenderer.invoke("team-refresh"),
  onChanged: (listener) => {
    ipcRenderer.on("team-changed", (_event, project: string, session: string) => listener(project, session));
  },
};

const api: DesktopApi = {
  team,
  status: () => ipcRenderer.invoke("status"),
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
