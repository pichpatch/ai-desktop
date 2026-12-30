// What a browser page may ask for. Anything that is not on this list is refused, so a new function
// of the team is closed to the web until somebody adds it here.
import type { TeamApp } from "../team/app";
import type { Viewer } from "../team/viewer";

type Call = (team: TeamApp, me: Viewer, args: unknown[]) => unknown;

/** The owner's list. Left to the app's window: projects, models, roles, skills, accounts, settings, terminal, deleting. */
export const OWNER_CALLS: ReadonlyMap<string, Call> = new Map<string, Call>([
  ["view", (team, me) => team.view(me)],
  ["createSession", (team, me, [project]) => team.createSession(me, project)],
  ["openSession", (team, me, [project, session]) => team.openSession(me, project, session)],
  ["renameSession", (team, _me, [project, session, name]) => team.renameSession(project, session, name)],
  ["forkSession", (team, me, [project, session]) => team.forkSession(me, project, session)],
  ["send", (team, me, [text, thread, at]) => team.send(me, text, thread, place(at))],
  ["react", (team, me, [entry, emoji]) => team.react(me, entry, emoji)],
  ["docs", (team, me) => team.docs(me)],
  ["readDoc", (team, me, [path]) => team.readDoc(me, path)],
  ["act", (team, me, [action, role]) => team.act(me, action, role)],
  ["command", (team, me, [action]) => team.command(me, action)],
]);

/** The chat a message says it was written in. A web message must say it: a phone may have been away for long. */
function place(at: any): ChatPlace {
  if (typeof at?.project !== "string" || typeof at.session !== "string") throw new Error("The message does not say which chat it is for.");
  return { project: at.project, session: at.session, direct: typeof at.direct === "string" ? at.direct : undefined };
}
