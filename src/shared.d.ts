// Types shared by the main process, the preload and the window. No runtime code.

type CliId = "claude" | "codex" | "opencode" | "agy";
type CliState = "logged-in" | "logged-out" | "not-installed" | "unknown";
type TerminalAction = "run" | "signin";

interface UsageWindow {
  label: string;
  leftPercent: number;
  /** Epoch seconds. */
  resetsAt?: number;
  /** The reset time in the CLI's own words, when it gives no number. */
  resets?: string;
}

interface CliUsage {
  windows: UsageWindow[];
  /** Why there is no window. Empty when there is nothing to say. */
  note: string;
  /** OpenCode only: whether you gave the app a usage key. */
  key?: boolean;
}

interface CliStatus {
  id: CliId;
  name: string;
  state: CliState;
  detail: string;
  usage: CliUsage;
  /** The lowest remaining share of its windows, for the header; absent when unknown. */
  left?: number;
}

interface DesktopApi {
  status(): Promise<CliStatus[]>;
  openSite(id: CliId): Promise<void>;
  chooseFolder(): Promise<string>;
  folder(): Promise<string>;
  /** Saves your OpenCode usage key, or forgets it when empty; returns why not, else "". */
  usageKey(key: string): Promise<string>;
  start(id: CliId, action: TerminalAction, cols: number, rows: number): Promise<number>;
  input(session: number, data: string): void;
  resize(session: number, cols: number, rows: number): void;
  stop(session: number): void;
  onData(listener: (session: number, data: string) => void): void;
  onExit(listener: (session: number, code: number) => void): void;
  /** Whether the team can be opened in a browser. */
  web(): Promise<WebView>;
  setWeb(on: boolean): Promise<WebView>;
  /** Opens it in your own browser. */
  openWeb(): Promise<void>;
  /** The settings of this computer. */
  computer(): Promise<ComputerView>;
  setComputer(name: "awake" | "signIn", on: boolean): Promise<ComputerView>;
}

interface ComputerView {
  /** Held awake now. */
  awake: boolean;
  /** The app opens when you sign in. */
  signIn: boolean;
  /** Whether this system offers that. */
  canSignIn: boolean;
}

interface WebView {
  on: boolean;
  /** The address on this computer, "" while it is off. */
  address: string;
  /** Why it is off, or why its web address is closed; "" when nothing is wrong. */
  problem: string;
}

/** The CLIs a role can run on. */
type AgentCli = CliId;

interface ModelChoice {
  cli: AgentCli;
  model: string;
  /** Empty means the CLI's own default. */
  effort: string;
  /** The id of an API-key account; absent for your own sign-in. */
  account?: string;
}

/** A named API key. The key itself never leaves the main process. */
interface AccountView {
  id: string;
  name: string;
  cli: AgentCli;
  /** OpenCode only. */
  provider?: string;
}

/** A role, or a command as `/name`, whose app copy differs from the skills folder's. */
interface SyncChange {
  role: string;
  parts: { part: "skill" | "docs" | "command"; before: string; after: string }[];
}

/** A skill of an official repository, as the Skill index lists it. */
interface CatalogSkill {
  id: string;
  name: string;
  about: string;
  source: string;
  /** The AI its authors wrote it for; SKILL.md works with the others too. */
  madeFor: string;
  installed: boolean;
  applied: { role: string; ai: string }[];
  /** The plugin it belongs to, which Install downloads beside it. */
  plugin?: { files: number; scripts: number; downloaded: boolean };
}

interface CatalogView {
  skills: CatalogSkill[];
  /** The repositories that could not be read, or "". */
  why: string;
}

/** One entry of a skill's replace list. */
interface Replacement {
  key: string;
  value: string;
}

/** A skill's text and files, shown before you use it. */
interface SkillPreview {
  text: string;
  files: string[];
  scripts: string[];
  /** Whether the text is your own version. */
  edited: boolean;
  /** What the text may name, with what the app writes in its place; none until installed. */
  parameters: { name: string; value: string }[];
  /** Your replace list for it. */
  replacements: Replacement[];
  /** Keys found in the skill's files that the list may replace. */
  suggestions: Replacement[];
  /** What the text was read at. */
  commit: string;
}

/** A helper a role can hand work to; without a model of the role's CLI it runs on the role's. */
interface SubAgent {
  name: string;
  /** When the role should use it. */
  when: string;
  /** What it is told to be. */
  prompt: string;
  model?: { cli: AgentCli; model: string };
}

/** What the Settings screen shows. */
interface SettingsView {
  accounts: AccountView[];
  roles: string[];
  /** The app's copy of each role: its skill, and how it keeps documents. */
  roleTexts: { name: string; skill: string; docs: string; builtIn: boolean }[];
  /** The models a new feature's roles get. */
  models: Record<string, ModelChoice[]>;
  skillsFolder: string;
  subAgents: Record<string, SubAgent[]>;
}

interface ModelView extends ModelChoice {
  /** Pay-as-you-go account. */
  api: boolean;
  /** Epoch milliseconds until which it is not used, with the reason. */
  until?: number;
  why?: string;
  /** Why its account cannot be used. */
  problem?: string;
  accountName?: string;
}

/** One role's session: the dot colour, the countdown to its idle compaction and how full it is. */
interface RoleSessionView {
  state: "idle" | "working" | "compacting" | "compacted" | "cold" | "failed";
  /** Epoch milliseconds the idle compaction happens; only while idle. */
  deadlineAt?: number;
  /** Context used, percent of the window. */
  percent?: number;
  /** A topic fork is open, so compacting waits. */
  forked?: boolean;
  alert?: string;
}

interface RoleView {
  name: string;
  state: "free" | "working" | "blocked";
  /** The primary agent first, then up to three fallbacks. */
  models: ModelView[];
  /** Which of `models` the role runs on now: 0 unless the ones before it are not available. */
  using: number;
  session?: RoleSessionView;
  /** What a new session would lose (open topics), or "". */
  loses?: string;
  /** In this feature's chat. */
  member?: boolean;
  /** Tokens used in this feature. */
  tokens?: TokenUse;
  /** Its documents folder in this project, when you chose one. */
  docs?: string;
}

/** Tokens read (the prompt, cached parts included) and written (the reply). */
interface TokenUse {
  read: number;
  write: number;
}

/** A run that has not ended, with its reply so far. */
interface LiveRun {
  id: number;
  role: string;
  model: string;
  text: string;
  /** Epoch milliseconds. */
  startedAt: number;
  /** Where the reply will go. */
  thread?: number;
  dm?: string;
}

/** In a role's private chat: a thread of a feature's or the project's chat it replied in. */
interface ThreadLink {
  /** "project", or a feature's folder name. */
  session: string;
  thread: number;
  role: string;
  /** When the role first replied. */
  at: string;
  title: string;
}

/** A markdown file of the project, for the Docs tree. */
interface DocFile {
  path: string;
  title: string;
  summary: string;
  owner: string;
  updated: string;
  /** The product feature it belongs to, the same name in every role's folder; "" when it names none. */
  feature: string;
  /** The commit it was last checked against. */
  verified: string;
  /** The files it describes, from the project root. */
  code: string[];
  /** Has the document template's title and summary. */
  templated: boolean;
}

/** A conversation between two roles, relayed by the app. */
interface TopicView {
  id: number;
  from: string;
  to: string;
  question: string;
  status: string;
  exchanges: number;
}

interface ChatEntry {
  at: string;
  /** "you" (a person), "app" or a role. */
  from: string;
  /** Which person, when they came in with a name. */
  by?: string;
  text: string;
  kind: "message" | "notice";
  /** The roles it is for, besides its writer; a role is sent only what it wrote or is for. */
  to?: string[];
  /** Said in a role's private chat: only that role reads it. */
  dm?: string;
  /** Your message in a feature's or the project's chat, which every role reads. */
  channel?: boolean;
  /** A reply in the thread of the message at this place in the chat. */
  thread?: number;
  /** Who reacted, by emoji name: role names and "you". */
  reactions?: Record<string, string[]>;
  model?: string;
  api?: boolean;
  tokens?: TokenUse;
}

/** Something that waits for the owner. */
interface Waiting {
  kind: "no-model" | "interrupted" | "problem";
  role: string;
  text: string;
  /** The request it belongs to. */
  msg: number;
}

type CommandStatus = "running" | "waiting" | "paused" | "no-model" | "too-few-answers" | "round-limit" | "stopped" | "done";

/** One command on the Commands screen. */
interface CommandFile {
  name: string;
  text: string;
  /** You have your own file for it. */
  custom: boolean;
  /** It ships with the app, so it can be reset and not deleted. */
  builtin: boolean;
  /** Why it cannot be used, or "". */
  refused: string;
}

/** The step bar of the command in a session. */
interface CommandView {
  replyRole?: string;
  name: string;
  issue?: number;
  pr?: number;
  status: CommandStatus;
  why: string;
  waits?: "input" | "number" | "pr" | "owner" | "ask" | "ceiling" | "target" | "participants" | "yesno";
  /** Its role call waits for a model, the run limit or Retry. */
  blocked: boolean;
  steps: { label: string; state: "done" | "current" | "waiting" | "skipped" }[];
  /** "round 2 of 3" in a review, else "". */
  round: string;
  unavailable: string[];
  tokens: string;
  /** Buttons of an `ask` step. */
  options: string[];
  /** The lead role's yes or no answers, which you can change. */
  answers: { key: string; yes: boolean }[];
  msg?: number;
  /** The role of the current step, for `Change models`. */
  role?: string;
}

interface SessionView {
  /** The role whose private chat this viewer shows. */
  direct?: string;
  /** The role that waits for your answer, if any, and the thread it asked in. */
  asking?: string;
  askingThread?: number;
  /** The role whose private chat it asked in; with neither it asked in the open chat. */
  askingDm?: string;
  chat: ChatEntry[];
  roles: RoleView[];
  /** The roles at work, each with how many of your messages wait to cut in. */
  running: { role: string; model: ModelChoice; api: boolean; waiting: number }[];
  waiting: Waiting | undefined;
  /** Role calls not started yet. */
  queued: number;
  command?: CommandView;
  topics: TopicView[];
  live?: LiveRun[];
}

interface ProjectView {
  id: string;
  name: string;
  directory: string;
  brief: string;
  sessions: string[];
  /** The features you named, by folder name; the others show as "Feature N". */
  titles: Record<string, string>;
}

interface TeamView {
  projects: ProjectView[];
  skillsFolder: string;
  /** Why the skills folder cannot be used, or "". */
  skillsError: string;
  /** Why the open session cannot be shown, or "". */
  sessionError: string;
  accounts: AccountView[];
  /** What typing "/" lists; `refused` says why a file cannot be used. */
  commands: { name: string; about: string; refused?: string }[];
  open?: SessionView & { project: string; session: string; links?: ThreadLink[] };
}

/** The chat a message was written in: a feature's, or in it a role's private one. */
interface ChatPlace {
  project: string;
  session: string;
  direct?: string;
}

type TeamAction = "talk" | "stop" | "switch" | "continue" | "retry" | "try-again" | "compact" | "compact-all" | "new" | "interrupt" | "refresh-skill";

interface TeamApi {
  view(): Promise<TeamView>;
  pickProjectFolder(): Promise<string>;
  createProject(name: string, brief: string): Promise<void>;
  createSession(project: string): Promise<void>;
  openSession(project: string, session: string): Promise<void>;
  /** An empty name gives the feature its number back. */
  renameSession(project: string, session: string, name: string): Promise<void>;
  /** Refused while the feature runs something. */
  deleteSession(project: string, session: string): Promise<void>;
  /** A new feature with the same models, chat members and conversation; its roles start new AI sessions. */
  forkSession(project: string, session: string): Promise<void>;
  /** `thread` replies under the message at that place in the chat; `at` is the chat you wrote it in. */
  send(text: string, thread?: number, at?: ChatPlace): Promise<void>;
  /** Puts your reaction on a message, or takes it off. */
  react(entry: number, emoji: string): Promise<void>;
  /** The markdown files of the open project. */
  docs(): Promise<DocFile[]>;
  readDoc(path: string): Promise<string>;
  /** `role` only for "try-again" from the roles panel. */
  act(action: TeamAction, role?: string): Promise<void>;
  /** A button of the step bar. */
  command(action: string): Promise<void>;
  commandFiles(): Promise<CommandFile[]>;
  /** Saves your command file; returns why it was refused, else "". `opened` is "" for a new or copied one. */
  saveCommand(text: string, opened: string): Promise<string>;
  /** Resets a default or deletes your own; returns why not, else "". */
  removeCommand(name: string): Promise<string>;
  setModels(role: string, models: ModelChoice[]): Promise<void>;
  chooseSkillsFolder(): Promise<void>;
  /** Where a dropped file or folder is on this Mac, "" when it has no path. */
  pathForFile(file: File): string;
  settings(): Promise<SettingsView>;
  /** Returns why the account was not saved, else "". */
  addAccount(name: string, cli: AgentCli, key: string, provider: string): Promise<string>;
  removeAccount(id: string): Promise<void>;
  setDefaultModels(role: string, models: ModelChoice[]): Promise<void>;
  /** A new role (`editing` is ""), or the role `editing` changed; returns why it was not saved, else "". */
  saveRole(name: string, skill: string, docs: string, editing: string): Promise<string>;
  /** Saves a role's sub-agents; returns why not, else "". */
  setSubAgents(role: string, list: SubAgent[]): Promise<string>;
  /** The built-in roles that differ from the skills folder's. */
  syncChanges(): Promise<SyncChange[]>;
  /** Replaces these built-in roles with the skills folder's. */
  sync(roles: string[]): Promise<void>;
  /** Asks for the role's documents folder in the open project; returns why not, else "". */
  browseDocs(role: string): Promise<string>;
  /** Returns why the role was not removed, else "". */
  removeRole(name: string): Promise<string>;
  /** The official skills; `refresh` reads the repositories again. */
  catalog(refresh: boolean): Promise<CatalogView>;
  skillPreview(id: string): Promise<SkillPreview>;
  /** Downloads a skill into the app's own folder. */
  /** `commit` is that of the text you were shown, so nothing newer is installed unread. */
  installSkill(id: string, commit?: string): Promise<void>;
  uninstallSkill(id: string): Promise<void>;
  /** Saves your version of an installed skill's text; "" goes back to the original. */
  editSkill(id: string, text: string): Promise<void>;
  /** Saves an installed skill's replace list, applied in order before `{BASE}`. */
  replaceInSkill(id: string, list: Replacement[]): Promise<void>;
  /** Gives an installed skill to a role on one AI or "any", or takes it back. */
  applySkill(id: string, role: string, ai: string, on: boolean): Promise<void>;
  /** The models `agy models` lists for your plan; none when it cannot be asked. */
  agyModels(): Promise<string[]>;
  /** A role run ended, so the usage may have changed. */
  onRunEnded(listener: () => void): void;
  onChanged(listener: () => void): void;
  /** The replies in progress of the open feature, as they grow. */
  onLive(listener: (runs: LiveRun[]) => void): void;
}
