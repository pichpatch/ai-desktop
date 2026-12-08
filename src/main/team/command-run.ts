// Runs one command in a session: its steps, review rounds, questions to the owner and the run
// ceiling. The app's own code decides; models only write, review and answer yes or no (Issue #2).
// Everything needed to go on after a quit is in command.yaml.
import { appendFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { type Command, type FlatStep, flatten, loadCommands, type RoleStep, type Takes, type When } from "./commands";
import { consult } from "./consult";
import { needsOwner, numberOf, PART_OWNER, PARTS, partsOf, verdictOf, yesOrNo } from "./endings";
import type { Deps, Engine, Tokens } from "./engine";
import type { Hub } from "./github";
import { choiceKey, choiceLabel, isRole, validChoice } from "./roles";
import type { Handle } from "./runner";

export const MAX_COMMAND_RUNS = 60;

const QUESTIONS: Record<When, string> = {
  ui: "Does this work change what the user sees?",
  sensitive: "Does this work touch logins, secrets, payments or personal data?",
  "new-layout": "Did design-lead draw a new layout (a wireframe)?",
  frontend: "Does this PR change frontend files?",
  "linked-issue": "Is there a linked Issue?",
};
/** The Progress line of an Issue that says a role's part is already written. */
const PROGRESS: Record<string, string> = { po: "PO", "design-lead": "Design", "design-tester": "Design", "tech-lead": "Technical", "qa-lead": "QA" };

interface Reviewer {
  role: string;
  /** Set when every model of the role reviews. */
  choice?: ModelChoice;
}

interface Review {
  round: number;
  who: Reviewer[];
  /** This round's answers. */
  got: Record<string, "accept" | "concerns">;
  /** Concerns not yet accepted, also of reviewers that went away. */
  open: Record<string, string>;
  /** The PR commit this round reviews. */
  head?: string;
  fix?: { roles: string[]; at: number };
  /** What the fixers answered, for the next round. */
  notes: string[];
}

interface State {
  run: string;
  name: string;
  steps: FlatStep[];
  at: number;
  status: CommandStatus;
  /** Why it waits, in the app's own words or the role's `Needs owner:` line. */
  why: string;
  /** What kind of answer a waiting command needs. */
  waits?: "input" | "number" | "pr" | "owner" | "ask" | "ceiling";
  /** What the typed command takes. */
  takes: Takes;
  input: string;
  issue?: number;
  pr?: number;
  /** The label the Issue must have before the steps from `at` on; `otherwise` gets it there. */
  gate?: { label: string; at: number; otherwise: FlatStep[]; command: string };
  /** The one checkout the building roles share; `own` when this command made the branch. */
  work?: { path: string; branch: string; own: boolean };
  /** The commit the last PR review round saw. */
  head?: string;
  /** The commit code-reviewer last accepted, or you passed: only that one is marked ready. */
  accepted?: string;
  /** The leads' concerns changed code. */
  changed: boolean;
  codeReviewed: boolean;
  /** Each review model's own session in this command. */
  sessions: Record<string, string>;
  /** Roles of a step that are done, for a step with several. */
  sub: number;
  /** The engine request of the role now working. */
  msg?: number;
  runs: number;
  answers: Partial<Record<When, boolean>>;
  /** Progress parts already ticked in an existing draft. */
  done: string[];
  skipped: number[];
  review?: Review;
  /** The owner's answer to the last question, given to the role that asked. */
  note?: string;
  tokens: { plan: number; api: number; unknown: boolean };
  /** The owner named an existing Issue whose finished parts are still to be read. */
  draft?: boolean;
  worktrees: string[];
  unavailable: string[];
}

export interface RunnerDeps {
  engine: Engine;
  team: Deps;
  hub: Hub;
  commandsDir: string;
  /** Tells the owner when the app is not in front; fixed words only. */
  notify(text: string): void;
  newId(): string;
}

const ENDED: CommandStatus[] = ["done", "stopped"];
const STATUSES: CommandStatus[] = ["running", "waiting", "paused", "no-model", "too-few-answers", "round-limit", "stopped", "done"];

/** Whether a saved command is one the app could have written: agents can edit the file. */
function sound(state: State, folder: string): boolean {
  const roleStep = (s: FlatStep) =>
    s.kind !== "role" ||
    (Array.isArray(s.roles) && s.roles.every((r) => isRole(r)) && (!s.review || s.fixer === "owner-of-part" || isRole(s.fixer ?? "")));
  const reviewers = state.review?.who;
  return (
    typeof state.run === "string" &&
    /^[A-Za-z0-9-]+$/.test(state.run) &&
    STATUSES.includes(state.status) &&
    Array.isArray(state.steps) &&
    state.steps.every((s) => ["role", "ask", "discuss"].includes(s?.kind) && Array.isArray(s.conditions) && roleStep(s)) &&
    Array.isArray(state.skipped) &&
    Array.isArray(state.worktrees) &&
    // The app removes the checkouts listed here, so only its own count.
    state.worktrees.every((w) => typeof w === "string" && w.startsWith(join(folder, "worktrees", `${state.run}-`)) && !w.includes("..")) &&
    (!state.work || (state.work.path === join(folder, "worktrees", `${state.run}-work`) && typeof state.work.branch === "string")) &&
    // A branch the app made always starts like this; agents push to the one named here.
    (!state.work?.own || state.work.branch.startsWith("ai-desktop/")) &&
    (!state.gate || (Number.isInteger(state.gate.at) && state.gate.at <= state.steps.length)) &&
    (!state.gate || (Array.isArray(state.gate.otherwise) && state.gate.otherwise.every((s) => Array.isArray(s?.conditions) && roleStep(s)))) &&
    typeof state.sessions === "object" &&
    state.sessions !== null &&
    (!reviewers || reviewers.every((r) => isRole(r.role) && (!r.choice || validChoice(r.choice))))
  );
}

export class CommandRunner {
  private state: State | undefined;
  private driving: Promise<void> | undefined;
  private running = new Set<Handle>();
  /** Raised by Stop, so that work started before it records nothing. */
  private generation = 0;
  /** The running total each CLI session last reported, across commands and chats. */
  private totals: Record<string, number>;
  private closed = false;

  /** Side effects: a command cut by a quit becomes paused; takes the engine's command hooks. Test: test/team-command-run.test.ts */
  constructor(private readonly deps: RunnerDeps) {
    const saved = deps.team.store.read<State | undefined>(this.file(), undefined);
    if (saved && sound(saved, deps.team.sessionDir)) this.state = saved;
    else if (saved) deps.engine.notice("The saved command could not be read, so it is dropped.");
    this.totals = deps.team.store.read<Record<string, number>>(this.totalsFile(), {});
    if (this.state && ENDED.includes(this.state.status)) this.removeCheckouts(this.state);
    if (this.state?.status === "running" || this.state?.status === "no-model") {
      this.state.status = "paused";
      this.save();
    }
    deps.engine.hooks = {
      mayRun: (msg) => this.mayRun(msg),
      ran: (msg, run) => {
        const mine = this.state?.msg === msg && this.active();
        if (mine) this.state!.runs++;
        this.count(run.choice, run.sessionId, run.tokens, mine);
      },
      blocked: (msg, kind) => {
        if (this.state?.msg !== msg) return;
        this.log("model.unavailable", { role: this.deps.engine.view().waiting?.role, reason: kind });
        if (kind === "no-model" && this.state.status === "running") this.state.status = "no-model";
        this.deps.notify(kind === "no-model" ? `/${this.state.name}: no model is available` : `/${this.state.name} is waiting for you`);
        this.save();
      },
    };
  }

  /** The state file of this session. */
  private file(): string {
    return join(this.deps.team.sessionDir, "command.yaml");
  }

  /** Where the sessions' running token totals are kept. */
  private totalsFile(): string {
    return join(this.deps.team.sessionDir, "tokens.yaml");
  }

  /** Writes the state. Side effect: command.yaml. */
  private save(): void {
    if (this.state) this.deps.team.store.write(this.file(), this.state);
    this.deps.team.changed();
  }

  /** One line of the command log; never prompt or reply text. Side effect: appends to the log. Test: test/team-command-run.test.ts */
  private log(event: string, extra: { role?: string; model?: string; round?: number; reason?: string } = {}): void {
    const state = this.state!;
    const line = { at: new Date().toISOString(), event, command: state.name, step: state.at + 1, ...extra };
    appendFileSync(join(this.deps.team.sessionDir, `command-${state.run}.log`), `${JSON.stringify(line)}\n`, { mode: 0o600 });
  }

  /** Whether a command is not finished yet. */
  active(): boolean {
    return !!this.state && !ENDED.includes(this.state.status);
  }

  /** Resolves when the command waits for the owner or has ended. Test: test/team-command-run.test.ts */
  settled(): Promise<void> {
    return this.driving ?? Promise.resolve();
  }

  /**
   * Starts a command you typed. Only this method starts one: nothing an agent writes reaches it.
   * Side effects: writes the state and starts runs. Test: test/team-command-run.test.ts
   */
  async start(name: string, input: string): Promise<void> {
    const { engine } = this.deps;
    engine.owner(`/${name}${input ? ` ${input}` : ""}`);
    const { commands, refused } = loadCommands(this.deps.commandsDir);
    const command = commands.get(name);
    if (!command) return engine.notice(refused.has(name) ? `/${name} is refused: ${refused.get(name)}` : `There is no command /${name}.`);
    if (this.active()) return engine.notice(`/${this.state!.name} is still running. Stop it first.`);
    const problem = await this.cannotStart(command, commands);
    if (problem) return engine.notice(`/${name} did not start. ${problem}`);
    // Two commands may have been typed while the checks ran.
    if (this.active()) return engine.notice(`/${this.state!.name} is still running. Stop it first.`);

    const number = /^#?(\d{1,7})$/.exec(input.trim());
    this.state = {
      run: this.deps.newId(),
      name,
      steps: flatten(name, commands),
      at: 0,
      status: "running",
      why: "",
      input: input.trim(),
      takes: command.takes,
      issue: number && command.takes === "issue" ? Number(number[1]) : undefined,
      pr: number && command.takes === "pr" ? Number(number[1]) : undefined,
      gate: command.otherwise
        ? { label: command.requiresLabel!, at: 0, otherwise: flatten(command.otherwise, commands), command: command.otherwise }
        : undefined,
      changed: false,
      codeReviewed: false,
      sessions: {},
      sub: 0,
      runs: 0,
      answers: {},
      done: [],
      skipped: [],
      tokens: { plan: 0, api: 0, unknown: false },
      worktrees: [],
      unavailable: [],
    };
    this.save();
    this.log("command.start");
    if (command.takes !== "none" && !this.state.input) return this.wait("input", this.inputQuestion(command));
    this.state.draft = !!this.state.issue;
    this.go();
  }

  /** What to ask when a command that takes something was typed alone. */
  private inputQuestion(command: Command): string {
    const asks = {
      topic: "What is the topic?",
      issue: "Which Issue? Reply with #number, or describe a new one.",
      pr: "Which PR? Reply with #number.",
      target: "Which target (a host or URL)?",
      none: "",
    };
    return asks[command.takes];
  }

  /** What stops a command from starting: unbuilt steps, git and GitHub, or too few models. Test: test/team-command-run.test.ts */
  private async cannotStart(command: Command, commands: Map<string, Command>): Promise<string> {
    const { engine, team, hub } = this.deps;
    const steps = flatten(command.name, commands);
    if (command.otherwise) steps.push(...flatten(command.otherwise, commands));
    if (steps.some((s) => s.kind === "discuss")) return "Discussion steps are not built yet.";
    for (const step of steps) {
      if (step.kind !== "role" || !step.all) continue;
      const few = step.roles.find((role) => engine.models(role).length < 2);
      if (few) return `Register at least 2 models for ${few}: it has ${engine.models(few).length}.`;
    }
    if (command.takes === "issue" || command.takes === "pr") return hub.missing(team.project.directory);
    return "";
  }

  /** Starts working through the steps unless already doing so. Side effect: runs agents. */
  private go(): void {
    if (this.driving || this.closed) return;
    const generation = this.generation;
    this.driving = this.drive(generation)
      .catch((error) => {
        // Stop already ended this work, and another command may be running by now.
        if (generation !== this.generation || this.closed) return;
        this.state!.status = "paused";
        this.state!.why = error instanceof Error ? error.message : String(error);
        this.deps.engine.notice(`/${this.state!.name} paused: ${this.state!.why}`);
        this.save();
      })
      .finally(() => {
        if (generation !== this.generation) return;
        this.driving = undefined;
        this.deps.team.changed();
        // Resume may have been pressed while the last step was still being recorded.
        if (this.state?.status === "running") this.go();
      });
  }

  /** Whether the work of `generation` still counts. */
  private current(generation: number): boolean {
    return generation === this.generation && !this.closed;
  }

  /** On an existing draft, the parts already ticked are not written again. Side effect: runs gh. Test: test/team-command-run.test.ts */
  private async readDraft(): Promise<boolean> {
    const state = this.state!;
    try {
      const { body } = await this.deps.hub.issue(this.deps.team.project.directory, state.issue!);
      state.done = [...body.matchAll(/^\s*- \[x\] (PO|Design|Technical|QA)\b/gim)].map((m) => m[1].toLowerCase());
      if (/^## Security\b/m.test(body)) state.done.push("security");
    } catch {
      if (this.state === state && this.active()) this.end("stopped", `Issue #${state.issue} cannot be read.`);
      return false;
    }
    state.draft = false;
    this.save();
    return true;
  }

  /** Runs steps until one waits for the owner, or all are done. Test: test/team-command-run.test.ts */
  private async drive(generation: number): Promise<void> {
    const state = this.state!;
    while (this.current(generation) && state.status === "running") {
      if (state.draft) {
        if (!(await this.readDraft())) return;
        continue;
      }
      if (state.gate && state.at === state.gate.at) {
        if (!(await this.gate()) || !this.current(generation)) return;
        continue;
      }
      const step = state.steps[state.at];
      if (!step) return this.finish(generation);
      if (step.recheck && !state.changed) {
        state.skipped.push(state.at);
        this.advance();
        continue;
      }
      if (step.branch && (!(await this.checkout()) || !this.current(generation))) return;
      const skip = await this.skips(step, generation);
      if (skip === undefined) return;
      if (skip) {
        state.skipped.push(state.at);
        this.advance();
        continue;
      }
      if (step.kind === "ask") return this.wait("ask", step.question);
      if (step.kind !== "role") return this.end("stopped", "This kind of step is not built yet.");
      if (step.command === "review-issue" && !state.issue) return this.wait("number", "Which Issue? Reply with its #number.");
      this.log("step.start", { role: step.roles.join(", ") });
      const passed = step.review ? await this.review(step, generation) : await this.work(step, generation);
      if (!passed || !this.current(generation)) return;
      this.log("step.end", { role: step.roles.join(", ") });
      this.advance();
    }
  }

  /**
   * Whether the Issue has the label the command requires. Without it the `otherwise` command is
   * put in front, and you are asked before going on. Side effects: runs gh. Test: test/team-implement.test.ts
   */
  private async gate(): Promise<boolean> {
    const state = this.state!;
    const gate = state.gate!;
    const generation = this.generation;
    if (state.issue) {
      const { labels, body } = await this.deps.hub.issue(this.deps.team.project.directory, state.issue);
      if (!this.current(generation)) return false;
      if (labels.includes(gate.label)) {
        if (/^## Security\b[\s\S]*?\bSEC-\d/m.test(body)) state.answers.sensitive = true;
        state.gate = undefined;
        this.save();
        return true;
      }
    }
    if (!gate.otherwise.length) {
      this.wait("owner", `Issue #${state.issue} is not "${gate.label}". Label it and press Continue, or Stop.`);
      return false;
    }
    const subject = state.issue ? `Issue #${state.issue}` : "There is no Issue yet, so it";
    this.deps.engine.notice(`${subject} is not "${gate.label}", so /${gate.command} runs first. No code changes until then.`);
    const ask: FlatStep = {
      kind: "ask",
      question: `Continue with /${state.name}?`,
      options: [
        { label: "Continue", then: "continue" },
        { label: "Stop here", then: "stop" },
      ],
      command: state.name,
      conditions: [],
    };
    state.steps.splice(state.at, 0, ...gate.otherwise, ask);
    gate.at = state.at + gate.otherwise.length + 1;
    gate.otherwise = [];
    this.save();
    return true;
  }

  /**
   * The checkout the building roles share: a new branch for an Issue, the PR's branch for a PR.
   * False when the command stops here. Side effects: fetches and adds a worktree. Test: test/team-implement.test.ts
   */
  private async checkout(): Promise<boolean> {
    const state = this.state!;
    const { hub, team, engine } = this.deps;
    const directory = team.project.directory;
    const generation = this.generation;
    if (state.work) {
      const { path, branch, own } = state.work;
      if (!own && (await this.onDefaultBranch(branch))) return false;
      await (own ? hub.newBranch(directory, path, branch) : hub.openBranch(directory, path, branch));
      return true;
    }
    const path = join(team.sessionDir, "worktrees", `${state.run}-work`);
    if (state.takes === "pr") {
      if (!state.pr) {
        this.wait("pr", "Which PR? Reply with its #number.");
        return false;
      }
      const pr = await hub.pr(directory, state.pr);
      if (!this.current(generation)) return false;
      if (pr.fork) {
        this.end("stopped", `PR #${pr.number} comes from a fork, which the agents cannot push to.`);
        return false;
      }
      if (await this.onDefaultBranch(pr.branch)) return false;
      await hub.openBranch(directory, path, pr.branch);
      if (!this.current(generation)) return void hub.removeIfClean(directory, path).catch(() => {}), false;
      state.work = { path, branch: pr.branch, own: false };
      state.issue ??= pr.closes[0];
      if (!state.issue) engine.notice(`PR #${pr.number} names no Issue that it closes, so the leads are skipped.`);
    } else {
      if (!state.issue) {
        this.wait("number", "Which Issue? Reply with its #number.");
        return false;
      }
      const branch = `ai-desktop/issue-${state.issue}-${state.run.slice(0, 6)}`;
      await hub.newBranch(directory, path, branch);
      if (!this.current(generation)) return void hub.removeIfClean(directory, path).catch(() => {}), false;
      state.work = { path, branch, own: true };
    }
    this.save();
    return true;
  }

  /** Ends the command for a PR from the default branch: its fixes would be pushed straight there. Test: test/team-implement.test.ts */
  private async onDefaultBranch(branch: string): Promise<boolean> {
    const generation = this.generation;
    const main = await this.deps.hub.defaultBranch(this.deps.team.project.directory);
    if (!this.current(generation)) return true;
    if (branch !== main) return false;
    this.end("stopped", `This PR is from the default branch ${main}, and agents never push to it.`);
    return true;
  }

  /** The PR commit to review, once the PR is this work's and all of it is pushed. Test: test/team-implement.test.ts */
  private async prHead(): Promise<string | undefined> {
    const state = this.state!;
    const { hub, team } = this.deps;
    const generation = this.generation;
    await this.find();
    if (!this.current(generation)) return undefined;
    if (!state.pr) {
      this.wait("pr", "No PR is known. Reply with its #number, or Stop.");
      return undefined;
    }
    const pr = await hub.pr(team.project.directory, state.pr);
    const work = state.work!;
    let problem = "";
    if (pr.branch !== work.branch) problem = `PR #${pr.number} is not from the branch ${work.branch}.`;
    else if (work.own && !pr.draft) problem = `PR #${pr.number} is not a draft, and it is not reviewed yet. Make it a draft.`;
    else if (work.own && state.issue && !pr.closes.includes(state.issue)) {
      problem = `PR #${pr.number} has no closing reference to Issue #${state.issue}.`;
    } else if (await hub.unpushed(work.path, work.branch)) {
      problem = `Commits in ${work.path} are not pushed to PR #${pr.number}.`;
    }
    if (!this.current(generation)) return undefined;
    if (!problem) return pr.head;
    // A wrong number given by a role or by you is looked up again.
    if (pr.branch !== work.branch) state.pr = undefined;
    this.wait("owner", `${problem} Put that right and press Continue, or Stop.`);
    return undefined;
  }

  /** Marks the PR ready when this command opened it and its reviews passed; never merges. Test: test/team-implement.test.ts */
  private async finish(generation: number): Promise<void> {
    const state = this.state!;
    const { hub, team, engine } = this.deps;
    if (state.work?.own && state.pr && state.codeReviewed) {
      const pr = await hub.pr(team.project.directory, state.pr);
      const moved = pr.head !== state.accepted || (await hub.unpushed(state.work.path, state.work.branch));
      if (!this.current(generation) || state.status !== "running") return;
      if (moved) engine.notice(`PR #${pr.number} has commits that code-reviewer did not accept, so it stays a draft.`);
      else {
        await hub.markReady(team.project.directory, pr.number);
        if (!this.current(generation)) return;
        engine.notice(`PR #${pr.number} is marked ready for review. Merging it is yours.`);
      }
    }
    this.end("done", "");
  }

  /** Moves to the next step. Side effect: writes the state. */
  private advance(): void {
    const state = this.state!;
    state.at++;
    state.sub = 0;
    state.msg = undefined;
    state.review = undefined;
    state.note = undefined;
    this.save();
  }

  /** Whether the step is left out; undefined when the command stopped while asking pm. Test: test/team-command-run.test.ts */
  private async skips(step: FlatStep, generation: number): Promise<boolean | undefined> {
    const state = this.state!;
    if (state.status !== "running") return undefined;
    if (step.kind === "role" && step.command === "issue" && state.done.length) {
      const part = step.roles[0] === "cyber-security" ? "security" : PROGRESS[step.roles[0]]?.toLowerCase();
      if (part && state.done.includes(part)) return true;
    }
    for (const condition of step.conditions) {
      if (condition === "linked-issue") {
        if (!state.issue) return true;
        continue;
      }
      if (state.answers[condition] === undefined) {
        let question = `${QUESTIONS[condition]} Answer with one word, yes or no, on the last line.`;
        if (condition === "frontend" && state.pr) {
          const { files } = await this.deps.hub.pr(this.deps.team.project.directory, state.pr);
          question = `Changed files:\n${files.slice(0, 200).join("\n")}\n\n${question}`;
        }
        const reply = await this.ask("pm", `${this.context()}\n\n${question}`, generation);
        if (reply === undefined) return undefined;
        state.answers[condition] = yesOrNo(reply);
        this.save();
      }
      if (!state.answers[condition]) return true;
    }
    return false;
  }

  /** Where the building and fixing roles of a step run: the branch checkout, if it has one. */
  private workFolder(step: FlatStep): string | undefined {
    return step.branch ? this.state!.work?.path : undefined;
  }

  /** What every request says first; `reads` for a reviewing role, `model` for a model in its own checkout. */
  private context(model = false, reads = false): string {
    const state = this.state!;
    const lines = [`Command /${state.name}.`];
    if (state.issue) lines.push(`The Issue is #${state.issue} of this project's GitHub repository.`);
    else if (state.takes !== "pr") lines.push(`The owner's request: ${state.input}`);
    const branch = state.steps[state.at]?.branch;
    if (branch && state.pr) lines.push(`The pull request is #${state.pr}.`);
    if (branch && model && state.pr) lines.push(`Your checkout is at its head; read the change with \`gh pr diff ${state.pr}\`.`);
    if (branch && !model && reads && state.work) {
      lines.push(`The branch ${state.work.branch} is checked out at ${state.work.path}; read the code there.`);
    }
    if (branch && !model && !reads && state.work) {
      lines.push(
        `You are in the checkout of the branch ${state.work.branch}, at ${state.work.path}. Read and change code only there;`,
        `push with \`git push origin HEAD:${state.work.branch}\`. Never push to the default branch, merge or deploy.`,
      );
    }
    return lines.join(" ");
  }

  /**
   * One role's answer through the queue, so it can ask others, fall back and hand off. After a
   * quit the same request goes on. Undefined when the command no longer wants it. Test: test/team-command-run.test.ts
   */
  private async ask(role: string, request: string, generation: number, cwd?: string): Promise<string | undefined> {
    const state = this.state!;
    const { engine } = this.deps;
    // Stop or Pause may have come while the caller was waiting for git or gh.
    if (!this.current(generation) || state.status !== "running") return undefined;
    if (state.msg !== undefined && engine.has(state.msg)) engine.resume(state.msg);
    else {
      state.msg = engine.request(role, request, cwd);
      this.save();
    }
    const msg = state.msg;
    const result = engine.result(msg);
    engine.wake();
    const reply = await result;
    if (!this.current(generation)) return undefined;
    state.msg = undefined;
    if (reply === undefined) {
      this.end("stopped", `${role}'s work was stopped.`);
      return undefined;
    }
    this.save();
    return reply;
  }

  /** A step that writes something: each of its roles in turn. Test: test/team-command-run.test.ts */
  private async work(step: FlatStep & RoleStep, generation: number): Promise<boolean> {
    const state = this.state!;
    while (state.sub < step.roles.length) {
      if (state.status !== "running") return false;
      const known = `${state.issue} ${state.pr}`;
      await this.find();
      // The cut call does not know the Issue or PR exists, so it is asked again with the number.
      if (known !== `${state.issue} ${state.pr}` && state.msg !== undefined) {
        this.deps.engine.cancel(state.msg);
        state.msg = undefined;
      }
      const lines = [this.context(), `Your step: ${step.do}.`];
      if (!state.issue) {
        const mark = `put the line \`ai-desktop-run: ${state.run}\` in its body`;
        lines.push(`No Issue exists yet. When you create it, ${mark} and end your reply with \`Issue: #N\`.`);
      }
      if (step.branch && !state.pr) {
        const mark = `put \`Closes #${state.issue}\` and the line \`ai-desktop-run: ${state.run}\` in its body`;
        lines.push(`No PR exists yet. If your step opens it, open it as a draft, ${mark} and end your reply with \`PR: #N\`.`);
      }
      if (state.note) lines.push(`The owner answered your question: ${state.note}`);
      lines.push("If only the owner can decide something, end your reply with `Needs owner: reason`.");
      const reply = await this.ask(step.roles[state.sub], lines.join("\n"), generation, this.workFolder(step));
      if (reply === undefined) return false;
      state.issue ??= numberOf(reply, "Issue");
      if (step.branch) state.pr ??= numberOf(reply, "PR");
      state.note = undefined;
      const owner = needsOwner(reply);
      if (owner) {
        this.wait("owner", owner);
        return false;
      }
      await this.find();
      state.sub++;
      this.save();
    }
    if (!state.issue && step.command === "issue") {
      // Without a number the next roles would each make their own Issue.
      state.sub = 0;
      this.wait("number", `${step.roles.at(-1)} named no Issue. Reply with its #number, or Stop.`);
      return false;
    }
    return true;
  }

  /** The Issue and PR this run created, found by their line, so none is made twice. Side effect: runs gh. Test: test/team-command-run.test.ts */
  private async find(): Promise<void> {
    const state = this.state!;
    const { hub, team } = this.deps;
    const none = () => undefined;
    if (!state.issue) state.issue = await hub.findIssue(team.project.directory, state.run).catch(none);
    if (!state.pr && state.steps[state.at]?.branch) state.pr = await hub.findPr(team.project.directory, state.run).catch(none);
    this.save();
  }

  /** The reviewers of a step: every model of the role with `all`, else the role itself. */
  private reviewers(step: FlatStep & RoleStep): Reviewer[] {
    if (!step.all) return step.roles.map((role) => ({ role }));
    return step.roles.flatMap((role) => this.deps.engine.models(role).map((choice) => ({ role, choice })));
  }

  /** The name a reviewer's answer is kept under. */
  private key(reviewer: Reviewer): string {
    return reviewer.choice ? `${reviewer.role} ${choiceKey(reviewer.choice)}` : reviewer.role;
  }

  /** A review step: rounds of verdicts and fixes until all accept, or the owner decides. Test: test/team-command-run.test.ts */
  private async review(step: FlatStep & RoleStep, generation: number): Promise<boolean> {
    const state = this.state!;
    state.review ??= { round: 1, who: this.reviewers(step), got: {}, open: {}, notes: [] };
    const review = state.review;
    for (;;) {
      if (review.fix && !(await this.fix(step, review, generation))) return false;
      if (state.status !== "running") return false;
      if (step.branch) {
        const head = await this.prHead();
        if (!head || !this.current(generation)) return false;
        const before = review.head ?? state.head;
        if (before && before !== head) {
          // Verdicts on older code do not count, and any change after an earlier step is rechecked.
          review.got = {};
          if (step.leads && !step.recheck) state.changed = true;
        }
        review.head = state.head = head;
        this.save();
      }
      const pending = review.who.filter((r) => !review.got[this.key(r)]);
      // Without a commit there are no separate checkouts, so models take turns in the project folder.
      const apart = step.all && (await this.deps.hub.hasCommit(this.deps.team.project.directory));
      if (apart) await Promise.all(pending.map((r) => this.reviewByModel(step, review, r, apart, generation)));
      else if (step.all) {
        for (const reviewer of pending) await this.reviewByModel(step, review, reviewer, apart, generation);
      }
      else {
        for (const reviewer of pending) {
          if (state.status !== "running") return false;
          await this.reviewByRole(step, review, reviewer, generation);
          if (!this.current(generation)) return false;
        }
      }
      if (!this.current(generation) || state.status !== "running") return false;

      const answered = Object.keys(review.got).length;
      if (step.all && answered < 2) {
        this.state!.status = "too-few-answers";
        this.state!.why = `Only ${answered} of ${review.who.length} models answered; a review needs 2.`;
        this.halt("too few answers");
        return false;
      }
      this.log("round.end", { round: review.round, reason: Object.keys(review.open).length ? "concerns" : "accept" });
      if (!Object.keys(review.open).length) {
        if (step.branch) {
          const now = await this.deps.hub.pr(this.deps.team.project.directory, state.pr!);
          if (!this.current(generation)) return false;
          // A commit pushed while they were reviewing: they look again.
          if (now.head !== review.head) continue;
        }
        return this.passed(step);
      }
      if (review.round >= step.rounds) {
        const open = Object.entries(review.open).map(([who, text]) => `## ${who}\n${text}`);
        const task = `The review did not agree after ${review.round} rounds. Tell the owner shortly what is agreed and what is not:`;
        const report = await this.ask("pm", [this.context(), task, ...open].join("\n\n"), generation);
        if (report === undefined) return false;
        state.status = "round-limit";
        state.why = `Still concerns after ${review.round} rounds. Only you can pass this.`;
        this.halt("round limit");
        return false;
      }
      const fixers = await this.fixers(step, review, generation);
      if (!fixers) return false;
      review.fix = { roles: fixers, at: 0 };
      review.notes = [];
      this.save();
    }
  }

  /** Records that every reviewer accepted; for an Issue review, sets its label. Side effect: may run gh. Test: test/team-command-run.test.ts */
  private async passed(step: FlatStep & RoleStep): Promise<boolean> {
    const state = this.state!;
    if (step.all && step.roles.includes("code-reviewer") && step.branch) {
      state.codeReviewed = true;
      state.accepted = state.head;
    }
    if (step.all && step.roles.includes("issue-reviewer") && state.issue) {
      await this.deps.hub.setReady(this.deps.team.project.directory, state.issue);
      this.deps.engine.notice(`Issue #${state.issue} is now "ready to implement".`);
    }
    return true;
  }

  /** Who fixes the open concerns: the step's fixer, or each owner of a named part. Test: test/team-command-run.test.ts */
  private async fixers(step: FlatStep & RoleStep, review: Review, generation: number): Promise<string[] | undefined> {
    if (step.fixer !== "owner-of-part") return [step.fixer!];
    const texts = Object.values(review.open);
    const unread = texts.filter((text) => !partsOf(text).length);
    let all = texts.join("\n");
    if (unread.length) {
      const task = `For each part these review concerns are about, write one line \`Part: name\` with a name from: ${PARTS.join(", ")}.`;
      const assign = await this.ask("pm", [this.context(), task, ...unread].join("\n\n"), generation);
      if (assign === undefined) return undefined;
      all += `\n${assign}`;
    }
    const parts = partsOf(all);
    return parts.length ? parts.map((part) => PART_OWNER[part]) : ["po"];
  }

  /** The fixers in turn; false when the command stops here. Test: test/team-command-run.test.ts */
  private async fix(step: FlatStep & RoleStep, review: Review, generation: number): Promise<boolean> {
    const state = this.state!;
    const fix = review.fix!;
    while (fix.at < fix.roles.length) {
      if (state.status !== "running") return false;
      const role = fix.roles[fix.at];
      const concerns = Object.entries(review.open).map(([who, text]) => `## ${who}\n${text}`);
      const lines = [
        this.context(),
        `A review (${step.do}) found these concerns. Fix those about your part, or answer why no change is needed.`,
        "If a fix would change what the owner asked for, end your reply with `Needs owner: reason` instead.",
        ...concerns,
      ];
      if (state.note) lines.push(`The owner answered your question: ${state.note}`);
      const reply = await this.ask(role, lines.join("\n\n"), generation, this.workFolder(step));
      if (reply === undefined) return false;
      state.note = undefined;
      const owner = needsOwner(reply);
      if (owner) {
        this.wait("owner", owner);
        return false;
      }
      review.notes.push(`## ${role}\n${reply}`);
      fix.at++;
      this.save();
    }
    review.fix = undefined;
    review.round++;
    review.got = {};
    this.save();
    return true;
  }

  /** What a reviewer is asked: the whole task in a new session, what changed in a resumed one. */
  private reviewRequest(step: FlatStep & RoleStep, review: Review, resumed: boolean, model = false): string {
    const where =
      step.fixer === "owner-of-part"
        ? `Before each concern write \`Part: name\` (one of: ${PARTS.join(", ")}) and say where it is.`
        : "Say where each concern is.";
    const ending = `End with \`Verdict: accept\` or \`Verdict: concerns\`. ${where}`;
    const answers = review.notes.length ? `The earlier concerns were answered:\n\n${review.notes.join("\n\n")}` : "";
    if (resumed) return [`Check again: ${step.do}.`, answers, ending].filter(Boolean).join("\n\n");
    return [`${this.context(model, true)}\nYour task: ${step.do}. Do not change it yourself.`, answers, ending].filter(Boolean).join("\n\n");
  }

  /** One model's verdict in its own checkout; an unreadable one is asked for once. Test: test/team-command-run.test.ts */
  private async reviewByModel(
    step: FlatStep & RoleStep,
    review: Review,
    reviewer: Reviewer,
    apart: boolean,
    generation: number,
  ): Promise<void> {
    const state = this.state!;
    const { team, hub, engine } = this.deps;
    const choice = reviewer.choice!;
    const key = this.key(reviewer);
    const own = join(team.sessionDir, "worktrees", `${state.run}-${review.who.indexOf(reviewer) + 1}`);
    const path = apart ? own : team.project.directory;
    if (apart) {
      if (!state.worktrees.includes(path)) state.worktrees.push(path);
      this.save();
      await hub.worktree(team.project.directory, path, review.head);
      // Stop during the checkout would otherwise leave it behind.
      if (!this.current(generation)) return void (await hub.removeWorktree(team.project.directory, path).catch(() => {}));
    }
    const full = this.reviewRequest(step, review, false, true);
    let request = this.reviewRequest(step, review, !!state.sessions[key], true);
    for (let asked = 0; asked < 2; asked++) {
      if (!this.mayStart()) return;
      const sessionId = state.sessions[key];
      const question = { role: reviewer.role, choice, sessionId, request, full, cwd: path };
      const run = () => consult(team, question, this.running, () => !this.current(generation), () => state.runs++);
      // In the project folder itself it waits its turn like any other agent.
      const answer = apart ? await run() : await team.lock(path, run);
      if (!this.current(generation) || "stopped" in answer) return;
      this.count(choice, "reply" in answer ? answer.sessionId : sessionId, answer.tokens);
      const label = choiceLabel(choice);
      if ("unavailable" in answer) {
        if (!state.unavailable.includes(label)) state.unavailable.push(label);
        this.log("model.unavailable", { role: reviewer.role, model: label, round: review.round, reason: answer.unavailable.split(":")[0] });
        engine.notice(`${label} is not available (${answer.unavailable}).`);
        return this.save();
      }
      state.unavailable = state.unavailable.filter((u) => u !== label);
      if (answer.sessionId) state.sessions[key] = answer.sessionId;
      engine.say(reviewer.role, answer.reply, choice);
      const verdict = verdictOf(answer.reply);
      if (verdict) return this.record(review, key, verdict, answer.reply);
      if (asked) return this.record(review, key, "concerns", answer.reply);
      request = answer.sessionId ? "End your reply with exactly `Verdict: accept` or `Verdict: concerns`." : request;
    }
  }

  /** One role's verdict through the queue, on its first available model. Test: test/team-command-run.test.ts */
  private async reviewByRole(step: FlatStep & RoleStep, review: Review, reviewer: Reviewer, generation: number): Promise<void> {
    let reply = await this.ask(reviewer.role, this.reviewRequest(step, review, false), generation);
    if (reply === undefined) return;
    if (!verdictOf(reply)) {
      const again = await this.ask(reviewer.role, "End your reply with exactly `Verdict: accept` or `Verdict: concerns`.", generation);
      if (again === undefined) return;
      reply = `${reply}\n${again}`;
    }
    this.record(review, this.key(reviewer), verdictOf(reply) ?? "concerns", reply);
  }

  /** Keeps a verdict; an accept closes that reviewer's concern. Side effect: writes the state. */
  private record(review: Review, key: string, verdict: "accept" | "concerns", reply: string): void {
    review.got[key] = verdict;
    if (verdict === "accept") delete review.open[key];
    else review.open[key] = reply.slice(0, 8000);
    this.save();
  }

  /**
   * Notes a run's tokens, and adds them to the command's total when the run was the command's,
   * apart for pay-as-you-go accounts. Side effects: writes the files. Test: test/team-command-run.test.ts
   */
  private count(choice: ModelChoice, sessionId: string | undefined, tokens: Tokens, mine = true): void {
    let used = tokens.count;
    if (used !== undefined && tokens.total && sessionId) {
      used = Math.max(0, used - (this.totals[sessionId] ?? 0));
      this.totals[sessionId] = tokens.count!;
      this.deps.team.store.write(this.totalsFile(), this.totals);
    }
    if (!mine) return;
    if (used === undefined) this.state!.tokens.unknown = true;
    else this.state!.tokens[this.deps.team.api(choice) ? "api" : "plan"] += used;
    this.save();
  }

  /** Whether another agent may start; at the ceiling the command waits. Test: test/team-command-run.test.ts */
  private mayStart(): boolean {
    const state = this.state!;
    if (state.status !== "running") return false;
    if (state.runs < MAX_COMMAND_RUNS) return true;
    this.wait("ceiling", `The command used ${MAX_COMMAND_RUNS} agent runs. Continue?`);
    return false;
  }

  /** The engine asks this before each call of the command's request. Test: test/team-command-run.test.ts */
  private mayRun(msg: number): boolean {
    if (this.state?.msg !== msg) return true;
    // The engine asks only about calls that are free to run, so a model is back.
    if (this.state.status === "no-model") this.state.status = "running";
    return this.mayStart();
  }

  /** Makes the command wait for the owner. Side effects: writes the state and notifies. */
  private wait(waits: NonNullable<State["waits"]>, why: string): void {
    const state = this.state!;
    state.status = "waiting";
    state.waits = waits;
    state.why = why;
    this.deps.engine.notice(why);
    this.halt("waiting for the owner");
  }

  /** Logs, tells the owner and saves after the command stopped going on by itself. */
  private halt(reason: string): void {
    this.log("command.stop", { reason });
    this.deps.notify(`/${this.state!.name}: ${reason}`);
    this.save();
  }

  /** Ends the command and removes its checkouts. Side effects: writes the state and removes worktrees. Test: test/team-command-run.test.ts */
  private end(status: "done" | "stopped", why: string): void {
    const state = this.state!;
    state.status = status;
    state.why = why;
    state.waits = undefined;
    state.msg = undefined;
    if (why) this.deps.engine.notice(why);
    this.log("command.stop", { reason: status });
    if (status === "done") {
      this.deps.engine.notice(`/${state.name} is done.`);
      this.deps.notify(`/${state.name} is done`);
    }
    this.removeCheckouts(state);
    const { team, hub, engine } = this.deps;
    const work = state.work;
    if (work) {
      const kept = () => engine.notice(`The checkout of ${work.branch} is kept at ${work.path}.`);
      if (status === "stopped") kept();
      else void hub.removeIfClean(team.project.directory, work.path).then((removed) => removed || kept());
    }
    this.save();
  }

  /** Removes a command's review checkouts, keeping those that could not be removed for next time. */
  private removeCheckouts(state: State): void {
    const { team, hub } = this.deps;
    for (const path of state.worktrees) {
      void hub.removeWorktree(team.project.directory, path).then(
        () => {
          state.worktrees = state.worktrees.filter((w) => w !== path);
          if (this.state === state && !this.closed) this.save();
        },
        () => {},
      );
    }
  }

  /**
   * Your next plain message while the command asks for something. Returns whether it was used.
   * Side effects: writes the chat and goes on. Test: test/team-command-run.test.ts
   */
  message(text: string): boolean {
    const state = this.state;
    const waits = state?.status === "waiting" && !text.startsWith("@") ? state.waits : undefined;
    if (!state || (waits !== "input" && waits !== "number" && waits !== "pr" && waits !== "owner")) return false;
    this.deps.engine.owner(text);
    const number = /^#?(\d{1,7})$/.exec(text.trim());
    if (waits === "owner") state.note = text;
    else if (number && (waits === "pr" || (waits === "input" && state.takes === "pr"))) state.pr = Number(number[1]);
    else if (number) {
      state.issue = Number(number[1]);
      state.draft = waits === "input";
      const step = state.steps[state.at];
      // The step that named no Issue is done once its number is known.
      if (waits === "number" && step?.kind === "role" && !step.review) this.advance();
    } else if (waits === "input") state.input = text.trim();
    else {
      this.deps.engine.notice("Reply with the #number, or Stop.");
      return true;
    }
    this.resume();
    return true;
  }

  /** Goes on, unless the command has ended. Side effect: starts runs. Test: test/team-command-run.test.ts */
  private resume(): void {
    const state = this.state!;
    if (ENDED.includes(state.status)) return;
    state.status = "running";
    state.why = "";
    state.waits = undefined;
    this.save();
    // A request that is being waited for is let run again. After a quit nobody waits yet, and
    // starting it now would lose its reply, so `ask` starts it.
    if (this.driving && state.msg !== undefined) this.deps.engine.resume(state.msg);
    this.go();
  }

  /** A button of the step bar. Side effects: change the state; may start or kill runs. Test: test/team-command-run.test.ts */
  async act(action: string): Promise<void> {
    const state = this.state;
    if (!state) return;
    const { engine, team } = this.deps;
    if (action === "close") {
      if (this.active()) return;
      this.state = undefined;
      team.store.write(this.file(), null);
      return team.changed();
    }
    if (!this.active()) return;
    const step = state.steps[state.at];
    if (action === "stop") {
      this.generation++;
      this.driving = undefined;
      for (const handle of this.running) handle.stop("stop");
      this.running.clear();
      const msg = state.msg;
      this.end("stopped", `/${state.name} was stopped. Files stay as they are.`);
      if (msg !== undefined) engine.cancel(msg);
      return;
    }
    if (action === "pause" && state.status === "running") {
      state.status = "paused";
      return this.halt("paused");
    }
    if (action === "resume" && state.status === "paused") return this.resume();
    if (action === "continue" && state.status === "waiting" && (state.waits === "ceiling" || state.waits === "owner")) {
      if (state.waits === "ceiling") state.runs = 0;
      return this.resume();
    }
    if (action === "try-again" && state.status === "too-few-answers" && step?.kind === "role" && state.review) {
      for (const role of step.roles) team.availability.clear(engine.models(role).map(choiceKey));
      // The owner may have changed the models.
      state.review.who = this.reviewers(step);
      const current = state.review.who.map((r) => this.key(r));
      state.review.got = Object.fromEntries(Object.entries(state.review.got).filter(([key]) => current.includes(key)));
      state.unavailable = [];
      return this.resume();
    }
    if (action === "pass" && state.status === "round-limit" && step?.kind === "role") {
      engine.notice("You passed the review.");
      const generation = this.generation;
      await this.passed(step);
      // Stop may have come while the label was being set.
      if (!this.current(generation) || this.state !== state) return;
      this.advance();
      return this.resume();
    }
    const option = /^option:(\d+)$/.exec(action);
    if (option && state.status === "waiting" && state.waits === "ask" && step?.kind === "ask") {
      const chosen = step.options[Number(option[1])];
      if (!chosen) return;
      engine.owner(chosen.label);
      if (chosen.then === "stop") return this.end("done", "");
      this.advance();
      return this.resume();
    }
    const answer = /^answer:(ui|sensitive|new-layout|frontend)$/.exec(action)?.[1] as When | undefined;
    if (answer && state.answers[answer] !== undefined) {
      state.answers[answer] = !state.answers[answer];
      this.save();
    }
  }

  /** What the step bar shows. Test: test/team-command-run.test.ts */
  view(): CommandView | undefined {
    const state = this.state;
    if (!state) return undefined;
    const steps: CommandView["steps"] = state.steps.map((step, i) => ({
      label: step.kind === "ask" ? "ask" : step.kind === "role" ? step.roles.join(", ") : "discuss",
      state: state.skipped.includes(i) ? "skipped" : i < state.at || state.status === "done" ? "done" : i === state.at ? "current" : "waiting",
    }));
    const going = state.status === "running" || state.status === "no-model";
    const blocked = going && state.msg !== undefined && this.deps.engine.waitingMsg() === state.msg;
    const step = state.steps[state.at];
    const options = state.status === "waiting" && state.waits === "ask" && step?.kind === "ask" ? step.options.map((o) => o.label) : [];
    const { plan, api, unknown } = state.tokens;
    const parts = [`${plan.toLocaleString("en-US")} tokens`];
    if (api) parts.push(`[api] ${api.toLocaleString("en-US")}`);
    if (unknown) parts.push("some unknown");
    return {
      name: state.name,
      issue: state.issue,
      pr: state.pr,
      status: state.status,
      why: state.why,
      waits: state.waits,
      blocked,
      steps,
      round: state.review && step?.kind === "role" ? `round ${state.review.round} of ${step.rounds}` : "",
      unavailable: state.unavailable,
      tokens: plan || api ? parts.join(" · ") : unknown ? "tokens unknown" : "0 tokens",
      options,
      answers: Object.entries(state.answers).map(([key, yes]) => ({ key, yes: !!yes })),
      msg: state.msg,
      role: step?.kind === "role" ? step.roles[0] : undefined,
    };
  }

  /** The app is quitting: the command stays as it is on disk and shows as paused next time. */
  shutdown(): void {
    this.closed = true;
    for (const handle of this.running) handle.stop("quit");
  }
}
