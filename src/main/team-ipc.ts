// The window's requests about projects, roles and chat.
import { dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import type { Team } from "./engine";
import { skillsProblem } from "./skills";
import type { Store } from "./store";

export interface Wiring {
  team: Team;
  store: Store;
  /** Throws unless the request comes from our own page. */
  check(event: IpcMainInvokeEvent): void;
  window(): BrowserWindow;
}

/**
 * Starts a run without waiting for its end, but lets a refusal reach the window. Side effect:
 * a later failure is written to the chat by the engine. Checked by: pnpm smoke.
 */
function started(run: Promise<void>): Promise<void> {
  return Promise.race([run, new Promise<void>((resolve) => setImmediate(resolve))]);
}

/** Connects the window's team requests to the engine. Checked by: pnpm smoke. */
export function registerTeam({ team, store, check, window }: Wiring): void {
  // Only a folder the owner picked in the dialog can become a project.
  const picked = new Set<string>();
  const handle = (channel: string, run: (...args: any[]) => unknown) =>
    ipcMain.handle(channel, (event, ...args) => {
      check(event);
      return run(...args);
    });
  const choose = async (defaultPath?: string): Promise<string> => {
    const answer = await dialog.showOpenDialog(window(), { defaultPath, properties: ["openDirectory", "createDirectory"] });
    return answer.canceled ? "" : (answer.filePaths[0] ?? "");
  };
  const state = (): TeamState => {
    const skillsFolder = store.skillsFolder();
    return { projects: store.projects(), skillsFolder, skillsProblem: skillsProblem(skillsFolder) };
  };

  handle("team-state", state);
  handle("team-choose-directory", async () => {
    const directory = await choose();
    if (directory) picked.add(directory);
    return directory;
  });
  handle("team-choose-skills", async () => {
    const folder = await choose(store.skillsFolder());
    if (folder) store.setSkillsFolder(folder);
    return state();
  });
  handle("team-create-project", (name, directory, brief) => {
    if (typeof name !== "string" || !name.trim() || typeof brief !== "string") throw new Error("A project needs a name");
    if (!picked.has(directory)) throw new Error("Choose the project folder first");
    const project = store.createProject(name.slice(0, 100), directory, brief.slice(0, 5000));
    return { project, session: store.project(project).sessions[0].id };
  });
  handle("team-create-session", (project) => store.createSession(store.project(project).id));
  handle("team-session", (project, session) => team.view(project, session));
  handle("team-send", (project, session, text) => started(team.send(project, session, text)));
  handle("team-answer", (project, session, answer) => started(team.answer(project, session, answer)));
  handle("team-stop", (project, session) => team.stop(project, session));
  handle("team-switch", (project, session) => team.switchModel(project, session));
  handle("team-set-models", (project, session, role, models) => team.setModels(project, session, role, models));
  handle("team-refresh", () => team.refresh());
}
