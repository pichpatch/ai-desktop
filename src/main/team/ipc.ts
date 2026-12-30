// The window's requests about the team. Every one is checked to come from our own page.
import { app, dialog, ipcMain, Notification, powerMonitor, safeStorage, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { homedir } from "node:os";
import { join } from "node:path";
import { TeamApp } from "./app";
import type { Viewer } from "./viewer";

/**
 * Creates the team and connects it to the window. Side effects: creates the app folder and
 * registers the handlers. Checked by: pnpm smoke:team.
 */
export function registerTeam(
  check: (event: IpcMainInvokeEvent) => void,
  window: () => BrowserWindow | undefined,
  changed: () => void,
  ran: () => void,
  /** A reply in progress grew: for the browser pages. */
  grew: () => void = () => {},
  /** Whether somebody has the team open in a browser. */
  watched: () => boolean = () => false,
): TeamApp {
  /** A macOS notification when the app is not in front; a click opens that session. Checked by: pnpm smoke:team. */
  const notify = (text: string, open: (viewer: Viewer) => void) => {
    const front = window();
    if (!front || front.isFocused() || !Notification.isSupported()) return;
    const note = new Notification({ title: "AI Desktop", body: text });
    note.on("click", () => {
      open(me);
      window()?.show();
      app.focus({ steal: true });
    });
    note.show();
  };
  const home = process.env.AI_DESKTOP_HOME || join(homedir(), ".ai-desktop");
  const live = () => {
    try {
      window()?.webContents.send("team-live", team.live(me));
    } catch {
      // The open project or feature was deleted on disk. This runs in a timer: nobody would catch it.
    }
    grew();
  };
  /** The folder dialog; undefined when cancelled. */
  const choose = async (title: string, start: string): Promise<string | undefined> => {
    const front = window();
    // Only the window can show it.
    if (!front) return undefined;
    const picked = await dialog.showOpenDialog(front, { title, message: title, defaultPath: start, properties: ["openDirectory", "createDirectory"] });
    return picked.canceled ? undefined : picked.filePaths[0];
  };
  /** The question before a role's folder is made. */
  const askCreate = async (message: string, folder: string) => {
    const front = window();
    // Nobody at the computer would see the question, and the role would wait for ever: it gets the
    // usual folder, which Browse can change.
    if (!front || (watched() && !front.isFocused())) return "create" as const;
    const { response } = await dialog.showMessageBox(front, {
      type: "question",
      message,
      detail: `Create ${folder}/ in the project, or choose another folder. You can change it later with Browse.`,
      buttons: [`Create ${folder}/`, "Choose another…", "Cancel"],
      defaultId: 0,
      cancelId: 2,
    });
    return (["create", "choose", "cancel"] as const)[response];
  };
  const team: TeamApp = new TeamApp(home, changed, notify, homedir(), safeStorage, ran, live, choose, undefined, askCreate);
  /** The window: its open project and chat are its own, whatever a browser page shows. */
  const me = team.join();
  // After sleep the idle deadlines are worked out again from their timestamps.
  powerMonitor.on("resume", () => team.powerResumed());
  const handle = (channel: string, run: (...args: any[]) => unknown) => {
    ipcMain.handle(channel, (event, ...args) => {
      check(event);
      return run(...args);
    });
  };
  const pick = async (): Promise<string | undefined> => {
    const picked = await dialog.showOpenDialog(window()!, { defaultPath: app.getPath("home"), properties: ["openDirectory"] });
    return picked.canceled ? undefined : picked.filePaths[0];
  };
  handle("team-view", () => team.view(me));
  handle("team-pick-folder", async () => team.pickFolder(me, (await pick()) ?? ""));
  handle("team-create-project", (name, brief) => team.createProject(me, name, brief));
  handle("team-create-session", (project) => team.createSession(me, project));
  handle("team-open-session", (project, session) => team.openSession(me, project, session));
  handle("team-rename-session", (project, session, name) => team.renameSession(project, session, name));
  handle("team-delete-session", (project, session) => team.deleteSession(project, session));
  handle("team-fork-session", (project, session) => team.forkSession(me, project, session));
  handle("team-send", (text, thread, at) => team.send(me, text, thread, at));
  handle("team-react", (entry, emoji) => team.react(me, entry, emoji));
  handle("team-docs", () => team.docs(me));
  handle("team-read-doc", (path) => team.readDoc(me, path));
  handle("team-act", (action, role) => team.act(me, action, role));
  handle("team-command", (action) => team.command(me, action));
  handle("team-command-files", () => team.commandFiles());
  handle("team-save-command", (text, opened) => team.saveCommand(text, opened));
  handle("team-remove-command", (name) => team.removeCommand(name));
  handle("team-set-models", (role, models) => team.setModels(me, role, models));
  handle("team-skills-folder", async () => {
    const folder = await pick();
    if (folder) team.setSkillsFolder(folder);
  });
  handle("team-settings", () => team.settings());
  handle("team-add-account", (name, cli, key, provider) => team.addAccount(name, cli, key, provider));
  handle("team-remove-account", (id) => team.removeAccount(id));
  handle("team-default-models", (role, models) => team.setDefaultModels(role, models));
  handle("team-save-role", (name, skill, docs, editing) => team.saveRole(name, skill, docs, editing));
  handle("team-sub-agents", (role, list) => team.setSubAgents(role, list));
  handle("team-sync-changes", () => team.syncChanges());
  handle("team-sync", (roles) => team.sync(roles));
  handle("team-browse-docs", (role) => team.browseDocs(me, role));
  handle("team-remove-role", (name) => team.removeRole(name));
  handle("team-catalog", (refresh) => team.listSkills(refresh === true));
  handle("team-skill-preview", (id) => team.catalog.preview(String(id)));
  handle("team-skill-install", (id, commit) => team.catalog.install(String(id), typeof commit === "string" ? commit : undefined));
  handle("team-skill-uninstall", (id) => team.uninstallSkill(id));
  handle("team-skill-edit", (id, text) => team.editSkill(id, text));
  handle("team-skill-replace", (id, list) => team.replaceInSkill(id, list));
  handle("team-skill-apply", (id, role, ai, on) => team.applySkill(id, role, ai, on));
  handle("team-agy-models", () => team.agyModels());
  void team.checkAccounts().catch(() => {});
  return team;
}
