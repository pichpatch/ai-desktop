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

type AgentCliId = "claude" | "codex" | "opencode";
type RunState = "idle" | "running" | "limit" | "no-model" | "interrupted";
type RunAnswer = "continue" | "retry" | "stop";

interface ModelEntry {
  cli: AgentCliId;
  model: string;
  effort: string;
}

interface RoleView {
  name: string;
  state: "free" | "working" | "unavailable";
  models: (ModelEntry & { api: boolean; awayUntil?: number })[];
}

interface ChatMessage {
  /** "owner", "app" or a role. */
  from: string;
  to?: string;
  text: string;
  model?: string;
  api?: boolean;
  at: string;
}

interface SessionView {
  messages: ChatMessage[];
  roles: RoleView[];
  run: { status: RunState; role?: string; model?: string; activity?: string };
}

interface ProjectView {
  id: string;
  name: string;
  directory: string;
  brief: string;
  sessions: { id: string; name: string }[];
}

interface TeamState {
  projects: ProjectView[];
  skillsFolder: string;
  skillsProblem: string;
}

interface TeamApi {
  state(): Promise<TeamState>;
  chooseDirectory(): Promise<string>;
  chooseSkills(): Promise<TeamState>;
  createProject(name: string, directory: string, brief: string): Promise<{ project: string; session: string }>;
  createSession(project: string): Promise<string>;
  session(project: string, session: string): Promise<SessionView>;
  send(project: string, session: string, text: string): Promise<void>;
  answer(project: string, session: string, answer: RunAnswer): Promise<void>;
  stop(project: string, session: string): Promise<void>;
  switchModel(project: string, session: string): Promise<void>;
  setModels(project: string, session: string, role: string, models: ModelEntry[]): Promise<void>;
  refresh(): Promise<void>;
  onChanged(listener: (project: string, session: string) => void): void;
}

interface DesktopApi {
  team: TeamApi;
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
