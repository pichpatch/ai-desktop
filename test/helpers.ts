// Shared test set-up: a small skills folder, a temporary app folder and fake CLIs.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Team, type CliCheck, type Deps } from "../src/main/engine";
import { ROLES, skillName } from "../src/main/roles";
import type { AgentEvent, Outcome, RunRequest } from "../src/main/agents";
import { Store } from "../src/main/store";

/** A new empty folder. */
export function temp(): string {
  return mkdtempSync(join(tmpdir(), "ai-desktop-test-"));
}

/** Writes a file, making its folders. */
export function put(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** A skills folder with one small skill per role, laid out like the dev-team one. */
export function makeSkills(folder = temp()): string {
  for (const role of ROLES) {
    const head = `---\nname: ${role}\n---\n\n# ${role}\n\n`;
    const body = "Load [contract](../shared/contract/SKILL.md). Ask [dev](../dev/SKILL.md) when stuck.\n";
    put(join(folder, skillName(role), "SKILL.md"), head + body);
  }
  put(join(folder, "shared/contract/SKILL.md"), "---\nname: contract\n---\n\n# Contract\n\nBe honest. See [web](https://x.test/a).\n");
  put(join(folder, "devops/health.py"), "print('ok')\n");
  put(join(folder, "pentest/SKILL.md"), "# pentest\n");
  return folder;
}

export interface Script {
  reply?: string;
  events?: AgentEvent[];
  limit?: { resetsAt?: number };
  error?: string;
  /** Do not finish until stopped. */
  hang?: boolean;
}

export interface Fake {
  team: Team;
  store: Store;
  project: string;
  session: string;
  calls: RunRequest[];
  checks: Record<string, CliCheck>;
  clock: { now: number };
  /** Role names in the order they ran. */
  ran(): string[];
  chat(): string[];
}

/** The role a prompt was written for. */
export function roleOf(request: RunRequest): string {
  return request.role;
}

/** A team with a fake CLI adapter; `answer` decides what each run does. */
export function fakeTeam(answer: (request: RunRequest, n: number) => Script, directory = temp(), root = temp()): Fake {
  const store = new Store(root);
  store.setSkillsFolder(makeSkills());
  const project = store.createProject("Demo", directory, "A demo.");
  const session = store.projects()[0].sessions[0].id;
  const calls: RunRequest[] = [];
  const checks: Record<string, CliCheck> = {};
  const clock = { now: 1_000_000 };
  const deps: Deps = {
    check: async (cli) => checks[cli] ?? { state: "logged-in", detail: "", oauth: [] },
    start: async (request, onEvent) => {
      calls.push(request);
      const script = answer(request, calls.length);
      for (const event of script.events ?? []) onEvent(event);
      let finish!: (outcome: Outcome) => void;
      const done = new Promise<Outcome>((resolve) => (finish = resolve));
      const outcome: Outcome = { reply: script.reply, limit: script.limit, error: script.error, session: `s${calls.length}` };
      if (!script.hang) finish(outcome);
      return {
        done,
        stop: async () => finish({ stopped: true }),
      };
    },
    now: () => clock.now,
    changed: () => {},
  };
  const team = new Team(store, deps);
  return {
    team,
    store,
    project,
    session,
    calls,
    checks,
    clock,
    ran: () => calls.map(roleOf),
    chat: () => store.session(project, session).messages().map((m) => `${m.from}: ${m.text}`),
  };
}
