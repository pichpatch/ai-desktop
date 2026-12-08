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
}

interface CliStatus {
  id: CliId;
  name: string;
  state: CliState;
  detail: string;
  usage: CliUsage;
}

interface DesktopApi {
  status(): Promise<CliStatus[]>;
  openSite(id: CliId): Promise<void>;
  chooseFolder(): Promise<string>;
  folder(): Promise<string>;
  start(id: CliId, action: TerminalAction, cols: number, rows: number): Promise<number>;
  input(session: number, data: string): void;
  resize(session: number, cols: number, rows: number): void;
  stop(session: number): void;
  onData(listener: (session: number, data: string) => void): void;
  onExit(listener: (session: number, code: number) => void): void;
}

/** The CLIs a role can run on. `agy` is not driven yet (Issue #8). */
type AgentCli = "claude" | "codex" | "opencode";

interface ModelChoice {
  cli: AgentCli;
  model: string;
  /** Empty means the CLI's own default. */
  effort: string;
}

interface ModelView extends ModelChoice {
  /** Pay-as-you-go account. */
  api: boolean;
  /** Epoch milliseconds until which it is not used, with the reason. */
  until?: number;
  why?: string;
}

interface RoleView {
  name: string;
  state: "free" | "working" | "blocked";
  models: ModelView[];
}

interface ChatEntry {
  at: string;
  /** "you", "app" or a role. */
  from: string;
  text: string;
  kind: "message" | "notice";
  model?: string;
  api?: boolean;
}

/** Something that waits for the owner. */
interface Waiting {
  kind: "limit" | "no-model" | "interrupted" | "problem";
  role: string;
  text: string;
}

interface SessionView {
  chat: ChatEntry[];
  roles: RoleView[];
  running: { role: string; model: ModelChoice; api: boolean } | undefined;
  waiting: Waiting | undefined;
  /** Role calls not started yet. */
  queued: number;
}

interface ProjectView {
  id: string;
  name: string;
  directory: string;
  brief: string;
  sessions: string[];
}

interface TeamView {
  projects: ProjectView[];
  skillsFolder: string;
  /** Why the skills folder cannot be used, or "". */
  skillsError: string;
  /** Why the open session cannot be shown, or "". */
  sessionError: string;
  open?: SessionView & { project: string; session: string };
}

type TeamAction = "stop" | "switch" | "continue" | "retry" | "try-again";

interface TeamApi {
  view(): Promise<TeamView>;
  pickProjectFolder(): Promise<string>;
  createProject(name: string, brief: string): Promise<void>;
  createSession(project: string): Promise<void>;
  openSession(project: string, session: string): Promise<void>;
  send(text: string): Promise<void>;
  /** `role` only for "try-again" from the roles panel. */
  act(action: TeamAction, role?: string): Promise<void>;
  setModels(role: string, models: ModelChoice[]): Promise<void>;
  chooseSkillsFolder(): Promise<void>;
  onChanged(listener: () => void): void;
}
