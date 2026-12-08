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
