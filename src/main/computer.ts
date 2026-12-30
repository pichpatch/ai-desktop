// Two settings for a computer you reach from elsewhere: it stays awake while the app is open, and
// the app opens when you sign in. Both are off until you turn them on.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse, stringify } from "yaml";

/** What the system does for us; a stand-in in the tests. */
export interface Machine {
  platform: NodeJS.Platform;
  /** Your home folder. */
  home: string;
  /** What starts this app: the program, and the app's folder when it is not installed. */
  program: { path: string; args: string[] };
  /** Keeps the computer awake until the returned function is called. */
  stayAwake(): () => void;
  /** Windows' own list of programs that open at sign-in. `allowed` is false when you switched it off in Task Manager. */
  signIn: { get(): { listed: boolean; allowed: boolean }; set(on: boolean): void };
}

const LABEL = "com.pichpatch.ai-desktop";
const xml = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The file that makes macOS start the app at sign-in. Electron's own function can only name an
 * installed app, not one started with `pnpm start`. Test: test/computer.test.ts
 */
export function launchAgent(program: Machine["program"]): string {
  const words = [program.path, ...program.args].map((word) => `    <string>${xml(word)}</string>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${words}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
</dict>
</plist>
`;
}

export class Computer {
  private readonly file: string;
  private readonly agent: string;
  private release?: () => void;

  /** `folder` is the app's own folder, `~/.ai-desktop`. */
  constructor(
    folder: string,
    private readonly machine: Machine,
  ) {
    this.file = join(folder, "computer.yaml");
    this.agent = join(machine.home, "Library", "LaunchAgents", `${LABEL}.plist`);
  }

  view(): ComputerView {
    const { platform } = this.machine;
    return { awake: !!this.release, signIn: this.opens(), canSignIn: platform === "darwin" || platform === "win32" };
  }

  /**
   * What you chose, again after a restart. The program can have moved since (an update of Electron
   * does that), so the sign-in entry is written again when it names another one. Test: test/computer.test.ts
   */
  resume(): void {
    const saved = this.read();
    if (saved?.awake === true) this.stay(true);
    try {
      if (saved?.signIn === true && !this.listed()) this.register(true);
    } catch {
      // Settings shows that it is off; the app opens all the same.
    }
  }

  /** Side effects: writes computer.yaml, and holds the computer awake or changes the sign-in entry. Test: test/computer.test.ts */
  set(name: unknown, on: boolean): ComputerView {
    const saved = this.read();
    if (!saved) throw new Error(`${this.file} cannot be read. Correct it or delete it.`);
    if (name === "awake") this.stay(on);
    else if (name === "signIn" && this.view().canSignIn) this.register(on);
    else throw new Error("Unknown setting");
    this.write({ ...saved, [name]: on });
    return this.view();
  }

  private stay(on: boolean): void {
    if (on) this.release ??= this.machine.stayAwake();
    else {
      this.release?.();
      this.release = undefined;
    }
  }

  /** Whether the entry is there and names this program. */
  private listed(): boolean {
    if (this.machine.platform === "darwin") return existsSync(this.agent) && readFileSync(this.agent, "utf8") === launchAgent(this.machine.program);
    return this.machine.platform === "win32" && this.machine.signIn.get().listed;
  }

  private opens(): boolean {
    return this.listed() && (this.machine.platform === "darwin" || this.machine.signIn.get().allowed);
  }

  private register(on: boolean): void {
    if (this.machine.platform === "win32") return this.machine.signIn.set(on);
    if (this.machine.platform !== "darwin") return;
    if (!on) return rmSync(this.agent, { force: true });
    mkdirSync(dirname(this.agent), { recursive: true });
    replace(this.agent, launchAgent(this.machine.program), 0o644);
  }

  /** What computer.yaml says; undefined when it is damaged, and then it is not written over. */
  private read(): Record<string, unknown> | undefined {
    if (!existsSync(this.file)) return {};
    try {
      const saved = parse(readFileSync(this.file, "utf8")) ?? {};
      return typeof saved === "object" && !Array.isArray(saved) ? saved : undefined;
    } catch {
      return undefined;
    }
  }

  private write(value: object): void {
    replace(this.file, stringify(value), 0o600);
  }
}

/** Writes a file whole or not at all. */
function replace(file: string, text: string, mode: number): void {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, text, { mode });
  renameSync(temporary, file);
}
