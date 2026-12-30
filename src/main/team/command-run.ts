// Runs one command in a session: its steps, review rounds, questions to the owner and the run
// ceiling. The app's own code decides; models only write, review and answer yes or no (Issue #2).
// Everything needed to go on after a quit is in command.yaml.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { type Command, type DiscussStep, type FlatStep, flatten, loadCommands, type RoleStep, type Takes, type When } from "./commands";
import { consult } from "./consult";
import { inRepository } from "./context";
import { assignedRoles, chosenModels, distinctModels, letter, loopbackOnly, type Participant, targetOf } from "./discuss";
import { isPending, needsOwner, numberOf, PART_OWNER, PARTS, partsOf, verdictOf, yesOrNo } from "./endings";
import type { Deps, Engine, Tokens } from "./engine";
import type { Hub } from "./github";
import { allRoles, choiceKey, choiceLabel, BUILDER, isRole, validChoice } from "./roles";
import type { Handle } from "./runner";

export const MAX_COMMAND_RUNS = 60;

const QUESTIONS: Record<When, string> = {
  "no-issue": "No Issue?",
  security: "Security review?",
  screen: "Does this PR change a screen?",
  ui: "Does this work change what the user sees?",
  sensitive: "Does this work touch logins, secrets, payments or personal data?",
  "new-layout": "Did design draw a new layout (a wireframe)?",
  frontend: "Does this PR change frontend files?",
  "linked-issue": "Is there a linked Issue?",
};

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
  blocked?: string;
  /** A fresh reviewer's question, and your answers: each new reviewer session is told them. */
  question?: string;
  answered?: string[];
}

interface Talk {
  round: number;
  who: Participant[];
  got: Record<string, "accept" | "concerns">;
  /** Concerns not yet accepted, also of models that went away. */
  open: Record<string, string>;
  /** This round's replies, and the ones before it that everyone has seen. */
  replies: Record<string, string>;
  previous: string;
  /** Everything said so far, for a model whose session is gone. */
  history: string;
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
  waits?: "input" | "number" | "pr" | "owner" | "ask" | "ceiling" | "target" | "participants" | "yesno";
  /** The condition the lead's reply left unclear, which the owner answers with yes or no. */
  unclear?: When;
  /** The pentest target you allowed. */
  allowed?: string;
  /** The models you chose for a brainstorm. */
  participants?: Participant[];
  rolesAsked?: boolean;
  talk?: Talk;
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
  /** The commit the PR review last accepted, or you passed: only that one is marked ready. */
  accepted?: string;
  codeReviewed: boolean;
  offered?: string;
  fullStarted?: boolean;
  brief?: string;
  replyRole?: string;
  issueBody?: string;
  reviewURL?: string;
  /** Each review model's own session in this command. */
  sessions: Record<string, string>;
  /** Roles of a step that are done, for a step with several. */
  sub: number;
  /** The engine request of the role now working. */
  msg?: number;
  runs: number;
  answers: Partial<Record<When, boolean>>;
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
  /** Whether a *.test or *.localhost name resolves only to this machine; the system lookup when not given. */
  resolveLocal?: (host: string) => Promise<boolean>;
}

const ENDED: CommandStatus[] = ["done", "stopped"];
const STATUSES: CommandStatus[] = ["running", "waiting", "paused", "no-model", "too-few-answers", "round-limit", "stopped", "done"];

/** Whether a saved command is one the app could have written: agents can edit the file. */
function sound(state: State, folder: string): boolean {
  const roleStep = (s: FlatStep) =>
    s.kind !== "role" ||
    (Array.isArray(s.roles) && s.roles.every((r) => isRole(r)) && (!s.review || s.fixer === "owner-of-part" || isRole(s.fixer ?? "")));
  const reviewers = state.review?.who;
  const speakers = [...(state.participants ?? []), ...(state.talk?.who ?? [])];
  return (
    speakers.every((p) => (!p.role || isRole(p.role)) && validChoice(p.choice)) &&
    state.steps?.every((s) => s?.kind !== "discuss" || s.who === "chosen" || isRole(s.who)) &&
    typeof state.run === "string" &&
    /^[A-Za-z0-9-]+$/.test(state.run) &&
    STATUSES.includes(state.status) &&
    (state.unclear === undefined || Object.hasOwn(QUESTIONS, state.unclear)) &&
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
  private fullConsent?: string;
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
    // A yes to a target is not taken from a file agents can edit: after a restart you type it again.
    if (this.state) delete this.state.allowed;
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
  async start(name: string, input: string, by = ""): Promise<void> {
    const { engine } = this.deps;
    engine.owner(`/${name}${input ? ` ${input}` : ""}`, by);
    const { commands, refused } = loadCommands(this.deps.commandsDir);
    const command = commands.get(name);
    if (!command) return engine.notice(refused.has(name) ? `/${name} is refused: ${refused.get(name)}` : `There is no command /${name}.`);
    if (this.active()) return engine.notice(`/${this.state!.name} is still running. Stop it first.`);
    // Explicit post-merge notification. Never initiate a merge or close the Issue.
    const merged = name === "implement" && /^merged\s+#?(\d+)$/i.exec(input.trim());
    if (merged) {
      const { hub, team } = this.deps;
      const dir = team.project.directory;
      const pr = await hub.pr(dir, Number(merged[1]));
      if (!pr.merged || pr.fork) return engine.notice("Cannot verify a merged project PR.");
      for (const id of pr.closes) {
        const issue = await hub.issue(dir, id);
        if (issue.labels.includes("in-progress")) await hub.transition(dir, id, "in-progress", "waiting-to-deploy");
      }
      engine.notice("Verified merge of PR #" + pr.number + ". Linked in-progress Issues are waiting-to-deploy.");
      engine.request("dev", "PR #" + pr.number + " was verified merged. Follow post-merge cleanup for its own clean worktree only. Preserve uncommitted work.");
      engine.wake();
      return;
    }
    const problem = await this.cannotStart(command, commands, input.trim());
    if (problem) return engine.notice(`/${name} did not start. ${problem}`);
    // Two commands may have been typed while the checks ran.
    if (this.active()) return engine.notice(`/${this.state!.name} is still running. Stop it first.`);

    // Words may follow a PR number ("#11 security"). Anywhere else the whole input must be the number:
    // "2 new buttons" is a request, not Issue #2.
    const after = command.takes === "pr" ? "(?:\\s|$)" : "(?:\\s+review only)?$";
    const number = new RegExp(`^(?:https://github\\.com/[^/]+/[^/]+/(?:issues|pull)/|#?)(\\d{1,7})${after}`, "i").exec(input.trim());
    // Resume the stopped workflow on its retained checkout.
    const prior = this.state;
    if (name === "implement" && number && prior?.name === name && prior.issue === Number(number[1]) &&
        prior.status === "stopped" && prior.work && !prior.offered && !prior.fullStarted) {
      const issue = await this.deps.hub.issue(this.deps.team.project.directory, prior.issue!);
      if (issue.labels.includes("in-progress")) {
        prior.status = "running";
        prior.why = "";
        prior.review = undefined;
        prior.msg = prior.note = prior.replyRole = undefined;
        this.log("command.resume");
        this.save();
        this.go();
        return;
      }
    }
    this.fullConsent = undefined;
    this.state = {
      run: this.deps.newId(),
      name,
      steps: flatten(name, commands),
      at: 0,
      status: "running",
      why: "",
      input: input.trim(),
      takes: command.takes,
      issue: number && (command.takes === "issue" || (command.takes === "topic" && !/review only$/i.test(input.trim()))) ? Number(number[1]) : undefined,
      pr: number && command.takes === "pr" ? Number(number[1]) : undefined,
      gate: command.otherwise
        ? { label: command.requiresLabel!, at: 0, otherwise: flatten(command.otherwise, commands), command: command.otherwise }
        : undefined,
      codeReviewed: false,
      sessions: {},
      sub: 0,
      runs: 0,
      answers: {},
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

  /** What stops a command from starting: git and GitHub, or too few models. Test: test/team-command-run.test.ts */
  private async cannotStart(command: Command, commands: Map<string, Command>, input: string): Promise<string> {
    const { engine, team, hub } = this.deps;
    const steps = flatten(command.name, commands);
    if (command.otherwise) steps.push(...flatten(command.otherwise, commands));
    for (const step of steps) {
      const all = step.kind === "discuss" && step.who !== "chosen" ? [step.who] : [];
      // The same model at another effort is still one model.
      const few = all.find((role) => this.models(role).length < 2);
      if (few) return `Register at least 2 models for ${few}: it has ${this.models(few).length}.`;
      if (step.kind === "discuss" && step.who === "chosen" && this.candidates().length < 2) return "Register at least 2 different models.";
    }
    const aboutIssue = command.takes === "topic" && /^#?\d{1,7}$/.test(input);
    // A branch and its PR need git and GitHub as much as an Issue does.
    if (command.takes === "issue" || command.takes === "pr" || aboutIssue || steps.some((step) => step.branch)) return hub.missing(team.project.directory);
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

  /** Reads the Issue you named, so a number that is not one ends the command. Side effect: runs gh. Test: test/team-command-run.test.ts */
  private async readDraft(): Promise<boolean> {
    const state = this.state!;
    try {
      state.issueBody = (await this.deps.hub.issue(this.deps.team.project.directory, state.issue!)).body;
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
      // Before any model runs on a target, it is on this machine or you said yes to it.
      const next = state.steps[state.at];
      if (next && (state.takes === "target" || (next.kind === "discuss" && next.who === "cybersecurity")) && !(await this.targetAllowed())) return;
      // The lookup took time: a stop or a restart in between ends this pass.
      if (!this.current(generation) || state.status !== "running") return;
      if (state.gate && state.at === state.gate.at) {
        if (!(await this.gate()) || !this.current(generation)) return;
        continue;
      }
      const step = state.steps[state.at];
      if (!step) return this.finish(generation);
      if (step.branch && (!(await this.checkout()) || !this.current(generation))) return;
      const skip = await this.skips(step, generation);
      if (skip === undefined) return;
      if (skip) {
        state.skipped.push(state.at);
        this.advance();
        continue;
      }
      if (step.kind === "ask") {
        if (step.command === "review-pr" && state.codeReviewed) {
          const { hub, team, engine } = this.deps;
          const pr = await hub.pr(team.project.directory, state.pr!);
          if (!this.current(generation)) return;
          if (pr.head !== state.accepted || await hub.unpushed(state.work!.path, pr.branch)) {
            return this.end("stopped", "PR changed after review. Run /review-pr again.");
          }
          if (!this.current(generation) || state.status !== "running") return;
          if (pr.draft) await hub.markReady(team.project.directory, pr.number);
          state.offered = pr.head;
          engine.notice("PR #" + pr.number + " ready for review at " + pr.head + ". Only you can merge.");
        }
        return this.wait("ask", step.question);
      }
      if (step.kind === "discuss") {
        this.log("step.start", { role: step.who });
        if (!(await this.discuss(step, generation)) || !this.current(generation)) return;
        this.log("step.end", { role: step.who });
        this.advance();
        continue;
      }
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
    if (!state.issue && state.name === "implement") {
      state.gate = undefined;
      this.save();
      return true;
    }
    if (state.issue) {
      const { labels, body } = await this.deps.hub.issue(this.deps.team.project.directory, state.issue);
      if (!this.current(generation)) return false;
      if (labels.includes(gate.label) || (state.name === "implement" && labels.includes("in-progress"))) {
        if (state.name === "implement") {
          if (!/\bAC-\d/i.test(body)) {
            this.wait("owner", "Missing AC- lines. Complete the Issue before building.");
            return false;
          }
          if (labels.includes(gate.label)) await this.deps.hub.transition(this.deps.team.project.directory, state.issue, gate.label, "in-progress");
        }
        if (/^## Security\b[\s\S]*?\bSEC-\d/m.test(body)) state.answers.sensitive = true;
        state.gate = undefined;
        this.save();
        return true;
      }
    }
    if (state.name === "implement") {
      this.end("stopped", "Finish the draft with /issue or check its ready-to-implement label.");
      return false;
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
    const { hub, team } = this.deps;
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
    } else {
      const what = state.issue ? "issue-" + state.issue : state.name === "implement" ? "brief" : state.name;
      const branch = "ai-desktop/" + what + "-" + state.run.slice(0, 6);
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
    if (pr.fork || pr.merged) problem = "PR cannot be reviewed on this branch.";
    else if (pr.branch !== work.branch) problem = `PR #${pr.number} is not from the branch ${work.branch}.`;
    else if (work.own && state.issue && !pr.closes.includes(state.issue)) {
      problem = `PR #${pr.number} has no closing reference to Issue #${state.issue}.`;
    } else if (await hub.unpushed(work.path, work.branch)) {
      problem = `Commits in ${work.path} are not pushed to PR #${pr.number}.`;
    }
    if (!this.current(generation)) return undefined;
    if (!problem) {
      await hub.syncHead?.(work.path, pr.head);
      return pr.head;
    }
    // A wrong number given by a role or by you is looked up again.
    if (pr.branch !== work.branch) state.pr = undefined;
    this.wait("owner", `${problem} Put that right and press Continue, or Stop.`);
    return undefined;
  }

  /** Whether a review is of the pushed PR head: the other reviews of a branch run before the PR exists. */
  private tracksHead(step: FlatStep & RoleStep): boolean {
    return !!step.branch && !!step.fresh;
  }

  /**
   * Ends a command whose steps are done. A command file with no `ask` step (an older one) still has
   * its own reviewed PR marked ready; never merges. Test: test/team-implement.test.ts
   */
  private async finish(generation: number): Promise<void> {
    const state = this.state!;
    const { hub, team, engine } = this.deps;
    if (!state.offered && state.work?.own && state.pr && state.codeReviewed) {
      const pr = await hub.pr(team.project.directory, state.pr);
      const moved = pr.head !== state.accepted || (await hub.unpushed(state.work.path, state.work.branch));
      if (!this.current(generation) || state.status !== "running") return;
      if (moved) engine.notice(`PR #${pr.number} has commits that the review did not accept, so it stays a draft.`);
      else if (pr.draft) {
        await hub.markReady(team.project.directory, pr.number);
        if (!this.current(generation)) return;
        engine.notice(`PR #${pr.number} is marked ready for review. Merging it is yours.`);
      }
    }
    this.end("done", "");
  }

  /** Whether the target is local or you typed a yes naming it; else the command waits (SEC-3). Test: test/team-discuss.test.ts */
  private async targetAllowed(): Promise<boolean> {
    const state = this.state!;
    const found = targetOf(state.input);
    if (!found) {
      state.input = "";
      this.wait("input", "Name one target: a host or URL, with no spaces.");
      return false;
    }
    const local = found.local && (!found.named || (await (this.deps.resolveLocal ?? loopbackOnly)(found.host)));
    if (local || state.allowed === found.target) return this.ignorePentest();
    this.wait("target", `${found.target} is not on this machine. To test it, type: yes ${found.target}`);
    return false;
  }

  /** A role's models, each once. Test: test/team-discuss.test.ts */
  private models(role: string): ModelChoice[] {
    return distinctModels([this.deps.engine.models(role)]);
  }

  /** Every model registered to any role, once. Test: test/team-discuss.test.ts */
  private candidates(): ModelChoice[] {
    return distinctModels(allRoles().map((role) => this.deps.engine.models(role)));
  }

  /**
   * Makes sure the project's .gitignore has `.pentest/` before a pentest runs: its findings show how to attack
   * the application and must never be committed (SEC-3). In a git project git itself must say the folder is
   * ignored and holds nothing tracked. Returns true; otherwise the command stops.
   * Test: test/team-discuss.test.ts
   */
  private ignorePentest(): boolean {
    if (this.state!.takes !== "target") return true;
    const directory = this.deps.team.project.directory;
    const file = join(directory, ".gitignore");
    const git = (...args: string[]): string | undefined => {
      try {
        // The project's git settings must not make git run a program.
        return execFileSync("git", ["-c", "core.fsmonitor=false", "-C", directory, ...args], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 });
      } catch {
        return undefined;
      }
    };
    const link = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;
    const stop = (why: string) => {
      this.end("stopped", `${why}, so the pentest does not run.`);
      return false;
    };
    try {
      if (link(file) || link(join(directory, ".pentest"))) return stop(".gitignore or .pentest is a link");
      // Told without git, so a git that fails or times out stops the test instead of passing it.
      const repository = inRepository(directory);
      // The folder itself must be excluded: git takes nothing back from below an excluded folder.
      mkdirSync(join(directory, ".pentest"), { recursive: true });
      const ignored = () => !repository || git("check-ignore", "-q", "--no-index", ".pentest") !== undefined;
      const text = existsSync(file) ? readFileSync(file, "utf8") : "";
      // Added at the end, where it wins over an earlier rule that takes the folder back.
      if (!text.split(/\r?\n/).some((line) => /^\/?\.pentest\/?\s*$/.test(line)) || !ignored()) {
        appendFileSync(file, `${text && !text.endsWith("\n") ? "\n" : ""}.pentest/\n`);
      }
      if (!ignored()) return stop("git does not ignore .pentest/");
      if (repository && git("ls-files", "--", ".pentest") !== "") return stop("Files in .pentest/ are already tracked by git");
      return true;
    } catch {
      return stop("Cannot add .pentest/ to the project's .gitignore");
    }
  }

  /** Who takes part: all models of the step's role, or the ones you choose. Undefined when it waits. Test: test/team-discuss.test.ts */
  private async participants(step: DiscussStep, generation: number): Promise<Participant[] | undefined> {
    const state = this.state!;
    if (step.who !== "chosen") return this.models(step.who).map((choice) => ({ role: step.who, choice }));
    if (!state.participants) {
      const list = this.candidates().map((choice, i) => `${letter(i)}) ${choiceLabel(choice)}`);
      const how = "Reply with at least 2 letters, each with a role if you like, such as: a c:qa";
      this.wait("participants", `Who takes part?\n${list.join("\n")}\n${how}`);
      return undefined;
    }
    if (state.issue && !state.rolesAsked) {
      const list = state.participants.map((p, i) => `${letter(i)}) ${choiceLabel(p.choice)}`);
      const task = `Read the Issue. Give each participant a role that helps discuss it, one line each, like \`a: qa\`.`;
      const reply = await this.ask(BUILDER, [this.context(), task, list.join("\n")].join("\n\n"), generation);
      if (reply === undefined) return undefined;
      state.participants = assignedRoles(reply, state.participants);
      state.rolesAsked = true;
      const named = state.participants.map((p) => `${choiceLabel(p.choice)}${p.role ? ` as ${p.role}` : ""}`);
      this.deps.engine.notice(`Taking part: ${named.join(", ")}.`);
      this.save();
    }
    return state.participants;
  }

  /** The topic or target every participant starts from. Test: test/team-discuss.test.ts */
  private subject(step: DiscussStep): string {
    const state = this.state!;
    const lines = [`Command /${state.name}. Your task: ${step.do}.`];
    if (state.issue) lines.push(`The topic is Issue #${state.issue} of this project's GitHub repository; read it.`);
    else if (state.allowed || state.takes === "target") {
      lines.push(
        `The target is ${state.input}. Test only this target.`,
        "Undo every change you make to it, and list each change with how you undid it.",
      );
    } else lines.push(`The topic: ${state.input}`);
    return lines.join("\n");
  }

  /** Rounds until every model accepts, or the round limit; the lead role sums up each one. Test: test/team-discuss.test.ts */
  private async discuss(step: DiscussStep, generation: number): Promise<boolean> {
    const state = this.state!;
    if (!state.talk) {
      const who = await this.participants(step, generation);
      if (!who) return false;
      state.talk = { round: 1, who, got: {}, open: {}, replies: {}, previous: "", history: "" };
      this.save();
    }
    const talk = state.talk;
    const key = (p: Participant) => `${p.role ?? ""} ${choiceKey(p.choice)}`;
    const ending =
      "End with `Verdict: accept` when you agree with where the discussion stands and have nothing to add, else `Verdict: concerns`.";
    for (;;) {
      if (state.status !== "running") return false;
      const apart = await this.deps.hub.hasCommit(this.deps.team.project.directory);
      // A pentest takes turns; a brainstorm's models speak at the same time.
      const together = apart && step.who === "chosen";
      const turn = async (participant: Participant) => {
        const news =
          talk.round === 1
            ? [this.subject(step), "This is round 1: give your view and end with `Verdict: concerns`, as you have not seen the others."]
            : [`Round ${talk.round}. What was said before:`, talk.previous, ending];
        // In a turn-taking discussion the model also hears this round's earlier turns.
        const said = together ? [] : Object.entries(talk.replies).map(([name, text]) => `## ${name}\n${text}`);
        const request = [...news, ...said].join("\n\n");
        // A model with no session yet in round 1 has missed nothing.
        const full = talk.round === 1 ? request : [this.subject(step), talk.history, ending, ...said].join("\n\n");
        const reply = await this.turn(participant, key(participant), request, full, apart, talk.who.indexOf(participant), talk.round, generation);
        if (reply === undefined) return;
        const verdict = verdictOf(reply) ?? "concerns";
        talk.got[key(participant)] = verdict;
        talk.replies[`${participant.role ?? "participant"} (${choiceLabel(participant.choice)})`] = reply.slice(0, 8000);
        if (verdict === "accept") delete talk.open[key(participant)];
        else talk.open[key(participant)] = reply.slice(0, 8000);
        this.save();
      };
      const pending = talk.who.filter((p) => !talk.got[key(p)]);
      if (together) await Promise.all(pending.map(turn));
      else {
        for (const participant of pending) {
          if (state.status !== "running") return false;
          await turn(participant);
        }
      }
      if (!this.current(generation) || state.status !== "running") return false;

      const answered = Object.keys(talk.got).length;
      if (answered < 2) {
        state.status = "too-few-answers";
        state.why = `Only ${answered} of ${talk.who.length} models answered; a discussion needs 2.`;
        this.halt("too few answers");
        return false;
      }
      const agreed = !Object.keys(talk.open).length;
      const last = agreed || talk.round >= step.rounds;
      const said = Object.entries(talk.replies).map(([name, text]) => `## ${name}\n${text}`);
      const task = last
        ? `Round ${talk.round} was the last. Report to the owner what is agreed and what is not.`
        : `Sum up round ${talk.round} shortly for the participants: what is agreed and what is open.`;
      const summary = await this.ask(BUILDER, [this.context(), task, ...said].join("\n\n"), generation);
      if (summary === undefined) return false;
      this.log("round.end", { round: talk.round, reason: agreed ? "accept" : "concerns" });
      if (agreed) return true;
      if (talk.round >= step.rounds) {
        state.status = "round-limit";
        state.why = `Not agreed after ${talk.round} rounds. You decide.`;
        this.halt("round limit");
        return false;
      }
      talk.previous = [...said, `## ${BUILDER}'s summary\n${summary}`].join("\n\n");
      talk.history = `${talk.history}\n\n# Round ${talk.round}\n${talk.previous}`.slice(-40_000);
      talk.round++;
      talk.got = {};
      talk.replies = {};
      this.save();
    }
  }

  /** Moves to the next step. Side effect: writes the state. */
  private advance(): void {
    const state = this.state!;
    state.at++;
    state.sub = 0;
    state.msg = undefined;
    state.review = undefined;
    state.talk = undefined;
    state.note = undefined;
    this.save();
  }

  /** Whether the step is left out; undefined when the command stopped while asking the lead role. Test: test/team-command-run.test.ts */
  private async skips(step: FlatStep, generation: number): Promise<boolean | undefined> {
    const state = this.state!;
    if (state.status !== "running") return undefined;
    for (const condition of step.conditions) {
      if (condition === "no-issue") {
        if (state.issue) return true;
        continue;
      }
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
        const reply = await this.ask(BUILDER, `${this.context()}\n\n${question}`, generation);
        if (reply === undefined) return undefined;
        const answer = yesOrNo(reply);
        if (answer === undefined) return this.askOwner(condition);
        state.answers[condition] = answer;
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
    else if (state.takes !== "pr" && state.input) lines.push(`The owner's request: ${state.input}`);
    else if (state.takes === "none") lines.push("The owner's request names nothing more.");
    const branch = state.steps[state.at]?.branch;
    if (branch && state.pr) lines.push(`The pull request is #${state.pr}.`);
    if (branch && model && state.pr) lines.push(`Your checkout is at its head; read the change with \`gh pr diff ${state.pr}\`.`);
    if (branch && !model && reads && state.work) {
      lines.push(`The branch ${state.work.branch} is checked out at ${state.work.path}; read the code there.`);
    }
    if (state.brief && !model) lines.push("Confirmed brief: " + state.brief);
    if (branch && !model && !reads && state.work) {
      lines.push(
        `You are in the checkout of the branch ${state.work.branch}, at ${state.work.path}. Read and change code only there;`,
        "Never push to the default branch, merge or deploy.",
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
    if (state.replyRole === role && state.note) {
      request = state.note;
      this.deps.engine.audit("talk.end", role);
      state.replyRole = state.note = undefined;
    }
    if (state.msg !== undefined && engine.has(state.msg)) engine.resume(state.msg);
    else {
      const currentStep = state.steps[state.at];
      state.msg = engine.request(role, request, cwd, currentStep?.kind === "role" && currentStep.once);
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
    const question = needsOwner(reply);
    if (question) {
      state.replyRole = role;
      this.deps.engine.audit("talk.start", role);
      this.wait("owner", role + " — " + question);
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
      const role = step.roles[state.sub];
      if (step.branch && role === "qa" && state.pr) lines.push("PR #" + state.pr + " exists: update it instead of opening a second one.");
      if (step.command === "pentest") lines.push("The target is " + state.input + ". Test only this target.");
      if (step.command === "issue" && state.issue) lines.push("Read the current body first and finish what is missing; a line `Pending:` marks a part that is not written yet.");
      if (!state.issue && step.command === "issue") {
        const mark = `put the line \`ai-desktop-run: ${state.run}\` in its body`;
        lines.push(`No Issue exists yet. When you create it, ${mark} and end your reply with \`Issue: #N\`.`);
      }
      if (step.branch && !state.pr && role === "qa") {
        const mark = !state.issue ? "include ai-desktop-run: " + state.run : `put \`Closes #${state.issue}\` and the line \`ai-desktop-run: ${state.run}\` in its body`;
        lines.push(`No PR exists yet. If your step opens it, open it ready for review, not as a draft, ${mark} and end your reply with \`PR: #N\`.`);
      }
      if (state.note) lines.push(`The owner answered your question: ${state.note}`);
      lines.push("If only the owner can decide something, end your reply with `Needs owner: reason`.");
      if (step.once) {
        if (!state.offered || this.fullConsent !== state.offered) {
          this.end("stopped", "Full test needs explicit confirmation. Run /review-pr again.");
          return false;
        }
        if (!state.pr || !state.offered || (await this.deps.hub.pr(this.deps.team.project.directory, state.pr)).head !== state.offered) {
          this.end("stopped", "The reviewed commit changed. Run /review-pr again.");
          return false;
        }
        if (state.fullStarted && !state.replyRole) {
          this.end("stopped", "Full test already dispatched. Check the PR for results before requesting another run.");
          return false;
        }
        state.fullStarted = true;
        this.save();
      }
      const reply = await this.ask(step.roles[state.sub], lines.join("\n"), generation, this.workFolder(step));
      if (reply === undefined) return false;
      if (step.command === "issue") {
        state.issue ??= numberOf(reply, "Issue");
        if (state.issue && !(await this.readDraft())) return false;
      }
      if (!state.issue && step.conditions.includes("no-issue") && role === BUILDER) state.brief = reply;
      if (step.once && verdictOf(reply) !== "accept") {
        if (verdictOf(reply) !== "concerns") {
          this.end("stopped", "No full-test verdict. Verify the result on the PR.");
          return false;
        }
        state.steps.splice(state.at + 1, 0, {
          kind: "role", roles: ["dev"], all: false, review: false, rounds: 1, command: step.command, conditions: [], branch: true,
          do: "Investigate failures. Refer unrelated cases to the user. Fix, rerun only failed cases until passed, push and add to the PR description exactly: Note: the full test was not run again after the fix. Fixed and rerun: {cases}.\n" + reply,
        });
        this.save();
      }
      if (step.branch) state.pr ??= numberOf(reply, "PR");
      state.note = undefined;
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
    if (!state.issue && state.steps[state.at]?.command === "issue") state.issue = await hub.findIssue(team.project.directory, state.run).catch(none);
    if (!state.pr && state.steps[state.at]?.branch) state.pr = await hub.findPr(team.project.directory, state.run).catch(none);
    this.save();
  }

  /** The reviewers of a step: every model of the role with `all`, else the role itself. */
  private reviewers(step: FlatStep & RoleStep): Reviewer[] {
    if (step.fresh) return step.roles.map(role => ({ role, choice: this.deps.engine.current(role) }));
    if (!step.all) return step.roles.map((role) => ({ role }));
    return step.roles.flatMap((role) => this.models(role).map((choice) => ({ role, choice })));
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
      if (review.question && state.note) {
        (review.answered ??= []).push(`${review.question}\nThe owner answered: ${state.note}`);
        review.question = state.note = undefined;
      }
      if (this.tracksHead(step)) {
        const head = await this.prHead();
        if (!head || !this.current(generation)) return false;
        const before = review.head ?? state.head;
        if (before && before !== head) {
          // Verdicts on older code do not count, and any change after an earlier step is rechecked.
          if (!review.notes.length && ++review.round > step.rounds) {
            this.end("stopped", "Head changed during the last review round.");
            return false;
          }
          review.got = {};
          review.open = {};
        }
        review.head = state.head = head;
        this.save();
      }
      if (step.fresh && !Object.keys(review.got).length) {
        const { hub, team } = this.deps;
        const dir = team.project.directory;
        const issue = state.issue ? await hub.issue(dir, state.issue) : undefined;
        if (!step.branch) {
          if (!issue || isPending(issue.body)) {
            this.end("stopped", "Finish the pending parts with /issue before review.");
            return false;
          }
          state.issueBody = issue.body;
        } else {
          const pr = await hub.pr(dir, state.pr!);
          const spec = [issue?.body, pr.body].join("\n");
          if (!/\bAC-\d/i.test(spec) || !/purpose|brief|user requirement|requirement/i.test(spec)) {
            this.end("stopped", "Review requires a brief and AC- lines on the PR or its Issue.");
            return false;
          }
          state.answers.security = /\bSEC-\d/i.test(spec) || /\bsecurity\b|cybersecurity/i.test(state.input);
          if (step.include && Object.values(step.include).includes("screen") && state.answers.screen === undefined) {
            const answer = await this.ask(BUILDER, this.context(false, true) + "\nChanged files:\n" + pr.files.join("\n") +
              "\nDoes this PR change a screen? If yes give the built app address on a URL: line. End with yes or no.", generation);
            if (answer === undefined) return false;
            state.reviewURL = /^URL:\s*(https?:\/\/\S+)/mi.exec(answer)?.[1];
            const screen = yesOrNo(answer);
            if (screen === undefined) return this.askOwner("screen") ?? false;
            state.answers.screen = screen;
          }
        }
        if (!this.current(generation)) return false;
        review.notes = [];
        review.who = this.reviewers(step).filter(r => !step.include?.[r.role] || state.answers[step.include[r.role]]);
        if (!review.who.length) throw new Error("No reviewer selected.");
        review.blocked = undefined;
        this.save();
      }
      const pending = review.who.filter((r) => !review.got[this.key(r)]);
      // Without a commit there are no separate checkouts, so models take turns in the project folder.
      const apart = (step.fresh || step.all) && (await this.deps.hub.hasCommit(this.deps.team.project.directory));
      if (apart) await Promise.all(pending.map((r) => this.reviewByModel(step, review, r, apart, generation)));
      else if (step.all || step.fresh) {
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

      if (review.blocked) {
        const reason = review.blocked;
        review.got = {};
        review.blocked = undefined;
        review.question = reason;
        this.wait("owner", reason);
        return false;
      }
      if (Object.keys(review.got).length < review.who.length) {
        state.status = "too-few-answers";
        state.why = "A required reviewer did not respond. Check its model and retry.";
        this.halt("missing verdict");
        return false;
      }
      if (step.fresh && !step.branch && state.issue) {
        const issue = await this.deps.hub.issue(this.deps.team.project.directory, state.issue);
        if (issue.body !== state.issueBody) {
          if (issue.labels.includes("ready-to-implement")) await this.deps.hub.transition(this.deps.team.project.directory, state.issue, "ready-to-implement", "draft");
          if (++review.round > step.rounds) {
            this.end("stopped", "Issue changed during the last review.");
            return false;
          }
          review.got = {};
          review.open = {};
          continue;
        }
      }
      this.log("round.end", { round: review.round, reason: Object.keys(review.open).length ? "concerns" : "accept" });
      if (step.fresh && /\sreview only$/i.test(state.input)) {
        this.end("done", "Review only. No fixes or status changes.");
        return false;
      }
      if (!Object.keys(review.open).length) {
        if (this.tracksHead(step)) {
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
        const report = await this.ask(BUILDER, [this.context(), task, ...open].join("\n\n"), generation);
        if (report === undefined) return false;
        state.status = "round-limit";
        state.why = `Still concerns after ${review.round} rounds. Only you can pass this.`;
        this.halt("round limit");
        return false;
      }
      if (step.fresh && !step.branch && state.issue) {
        const dir = this.deps.team.project.directory;
        const issue = await this.deps.hub.issue(dir, state.issue);
        if (issue.labels.includes("ready-to-implement")) await this.deps.hub.transition(dir, state.issue, "ready-to-implement", "draft");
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
    if (this.tracksHead(step)) {
      state.codeReviewed = true;
      state.accepted = state.head;
    }
    if (step.fresh && !step.branch && state.issue) {
      await this.deps.hub.setReady(this.deps.team.project.directory, state.issue);
      this.deps.engine.notice(`Issue #${state.issue} is now "ready-to-implement".`);
    }
    return true;
  }

  /** Who fixes the open concerns: the step's fixer, or each owner of a named part. Test: test/team-command-run.test.ts */
  private async fixers(step: FlatStep & RoleStep, review: Review, generation: number): Promise<string[] | undefined> {
    if (step.fixer !== "owner-of-part") return [step.fixer!];
    const texts = Object.values(review.open).map(t => /\bAC-/i.test(t) ? t + "\nPart: Acceptance criteria" : t);
    const unread = texts.filter((text) => !partsOf(text).length);
    let all = texts.join("\n");
    if (unread.length) {
      const task = `For each part these review concerns are about, write one line \`Part: name\` with a name from: ${PARTS.join(", ")}.`;
      const assign = await this.ask(BUILDER, [this.context(), task, ...unread].join("\n\n"), generation);
      if (assign === undefined) return undefined;
      all += `\n${assign}`;
    }
    const parts = partsOf(all);
    if (!parts.length) {
      this.wait("owner", "No section owner identified. Check the findings before retrying.");
      return undefined;
    }
    // One role may own several parts; it fixes them in one turn.
    return [...new Set(parts.map(part => PART_OWNER[part]))];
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
      if (this.tracksHead(step)) lines.push("Fix blockers, test only changed code, reply to each finding, then push with `git push origin HEAD:" + state.work?.branch + "`. Report disagreement as Verdict: disagree.");
      else if (step.command === "implement") lines.push("Correct only your part and report. Never weaken tests. Commit without pushing.");
      if (step.fixer === "owner-of-part" && role === BUILDER) lines.push("Get the user's words before editing Why or What.");
      const reply = await this.ask(role, lines.join("\n\n"), generation, this.workFolder(step));
      if (reply === undefined) return false;
      state.note = undefined;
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
    const ending = [...(review.answered ?? []), `End with \`Verdict: accept\` or \`Verdict: concerns\`. ${where}`].join("\n\n");
    if (step.fresh) {
      const state = this.state!;
      return [step.branch ? "PR #" + state.pr : "Issue #" + state.issue, step.do, ending].join("\n");
    }
    const answers = review.notes.length ? `The earlier concerns were answered:\n\n${review.notes.join("\n\n")}` : "";
    if (resumed) return [`Check again: ${step.do}.`, answers, ending].filter(Boolean).join("\n\n");
    return [`${this.context(model, true)}\nYour task: ${step.do}. Do not change it yourself.`, answers, ending].filter(Boolean).join("\n\n");
  }

  /** One model's verdict on a review, in its own checkout. Test: test/team-command-run.test.ts */
  private async reviewByModel(
    step: FlatStep & RoleStep,
    review: Review,
    reviewer: Reviewer,
    apart: boolean,
    generation: number,
  ): Promise<void> {
    const key = this.key(reviewer);
    if (step.fresh || step.all) delete this.state!.sessions[key];
    const address = reviewer.role === "design" && this.state!.reviewURL ? "\nBuilt app: " + this.state!.reviewURL : "";
    const full = this.reviewRequest(step, review, false, true) + address;
    const request = this.reviewRequest(step, review, !!this.state!.sessions[key], true);
    const participant = { role: reviewer.role, choice: reviewer.choice! };
    const index = review.who.indexOf(reviewer);
    const reply = await this.turn(participant, key, request, full, apart, index, review.round, generation, review.head);
    if (reply !== undefined) {
      if (needsOwner(reply)) review.blocked = reviewer.role + ": " + needsOwner(reply);
      if (verdictOf(reply)) this.record(review, key, verdictOf(reply)!, reply);
    }
  }

  /**
   * One model's reply in its own session and checkout; a missing verdict is asked for once.
   * Undefined when it is not available or the command moved on. Test: test/team-command-run.test.ts
   */
  private async turn(
    participant: Participant,
    key: string,
    request: string,
    full: string,
    apart: boolean,
    index: number,
    round: number,
    generation: number,
    head?: string,
  ): Promise<string | undefined> {
    const state = this.state!;
    const { team, hub, engine } = this.deps;
    const { choice, role } = participant;
    const own = join(team.sessionDir, "worktrees", `${state.run}-${index + 1}`);
    const path = apart ? own : team.project.directory;
    if (apart) {
      if (!state.worktrees.includes(path)) state.worktrees.push(path);
      this.save();
      await hub.worktree(team.project.directory, path, head);
      // Stop during the checkout would otherwise leave it behind.
      if (!this.current(generation)) return void (await hub.removeWorktree(team.project.directory, path).catch(() => {}));
    }
    let asking = request;
    let said: string | undefined;
    for (let asked = 0; asked < 2; asked++) {
      if (!this.mayStart()) return said;
      // Counted before any await, so models running side by side cannot pass the ceiling together.
      state.runs++;
      let runs = 0;
      const sessionId = state.sessions[key];
      const question = { role, choice, sessionId, request: asking, full, cwd: path };
      const again = () => runs++ && state.runs++;
      const run = () => consult(team, question, this.running, () => !this.current(generation), again);
      // In the project folder itself it waits its turn like any other agent.
      engine.audit(sessionId ? "continue" : "start", role ?? "participant", choice, sessionId);
      const answer = apart ? await run() : await team.lock(path, run);
      if (!this.current(generation) || "stopped" in answer) return undefined;
      this.count(choice, "reply" in answer ? answer.sessionId : sessionId, answer.tokens);
      const label = choiceLabel(choice);
      if ("unavailable" in answer) {
        engine.audit("failed", role ?? "participant", choice);
        if (!state.unavailable.includes(label)) state.unavailable.push(label);
        this.log("model.unavailable", { role, model: label, round, reason: answer.unavailable.split(":")[0] });
        engine.notice(`${label} is not available (${answer.unavailable}).`);
        this.save();
        return undefined;
      }
      state.unavailable = state.unavailable.filter((u) => u !== label);
      if (answer.sessionId) state.sessions[key] = answer.sessionId;
      engine.audit("report", role ?? "participant", choice, answer.sessionId, verdictOf(answer.reply));
      engine.say(role ?? "participant", answer.reply, choice, answer.usage);
      said = said ? `${said}\n${answer.reply}` : answer.reply;
      if (verdictOf(answer.reply) || (state.review && needsOwner(answer.reply))) return said;
      if (answer.sessionId) asking = "End your reply with exactly `Verdict: accept` or `Verdict: concerns`.";
    }
    return said;
  }

  /** One role's verdict through the queue, on its first available model. Test: test/team-command-run.test.ts */
  private async reviewByRole(step: FlatStep & RoleStep, review: Review, reviewer: Reviewer, generation: number): Promise<void> {
    let reply = await this.ask(reviewer.role, this.reviewRequest(step, review, false), generation, this.workFolder(step));
    if (reply === undefined) return;
    if (!verdictOf(reply)) {
      const again = await this.ask(reviewer.role, "End your reply with exactly `Verdict: accept` or `Verdict: concerns`.", generation, this.workFolder(step));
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

  /** Waits for the owner's yes or no when the lead's answer to a condition could not be read; undefined so the caller stops. */
  private askOwner(condition: When): undefined {
    this.state!.unclear = condition;
    this.wait("yesno", `${QUESTIONS[condition]} dev's answer could not be read as yes or no. Type yes or no.`);
    return undefined;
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
    state.replyRole = undefined;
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
  message(text: string, by = ""): boolean {
    const state = this.state;
    const waits = state?.status === "waiting" && !text.startsWith("@") ? state.waits : undefined;
    const typed = ["input", "number", "pr", "owner", "target", "participants", "yesno"];
    if (!state || !waits || !typed.includes(waits)) return false;
    this.deps.engine.owner(text, by);
    if (waits === "target") {
      // Only these words, naming this target, allow it.
      if (text.trim().replace(/^yes\s+/i, "yes ") !== `yes ${state.input}`) {
        this.deps.engine.notice(`To test it, type: yes ${state.input}. Or Stop.`);
        return true;
      }
      state.allowed = state.input;
      this.resume();
      return true;
    }
    if (waits === "yesno") {
      const answer = yesOrNo(text);
      if (answer === undefined || !state.unclear) {
        this.deps.engine.notice("Type yes or no. Or Stop.");
        return true;
      }
      state.answers[state.unclear] = answer;
      delete state.unclear;
      this.resume();
      return true;
    }
    if (waits === "participants") {
      const chosen = chosenModels(text, this.candidates());
      if (typeof chosen === "string") this.deps.engine.notice(`${chosen} Reply again, or Stop.`);
      else {
        state.participants = chosen;
        this.resume();
      }
      return true;
    }
    const number = /^#?(\d{1,7})$/.exec(text.trim());
    if (waits === "owner" && state.replyRole) this.deps.engine.audit("from.user", state.replyRole);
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
  async act(action: string, by = ""): Promise<void> {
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
    if (action === "continue" && state.replyRole && !state.note) return engine.notice("Reply to " + state.replyRole + " first.");
    if (action === "continue" && state.status === "waiting" && (state.waits === "ceiling" || state.waits === "owner")) {
      if (state.waits === "ceiling") state.runs = 0;
      return this.resume();
    }
    if (action === "try-again" && state.status === "too-few-answers" && step?.kind === "discuss" && state.talk) {
      team.availability.clear(state.talk.who.map((p) => choiceKey(p.choice)));
      // The owner may have changed the role's models.
      if (step.who !== "chosen") state.talk.who = this.models(step.who).map((choice) => ({ role: step.who, choice }));
      state.unavailable = [];
      return this.resume();
    }
    if (action === "choose-again" && state.status === "too-few-answers" && step?.kind === "discuss" && step.who === "chosen") {
      for (const p of state.talk?.who ?? []) delete state.sessions[`${p.role ?? ""} ${choiceKey(p.choice)}`];
      state.participants = state.talk = undefined;
      state.rolesAsked = false;
      return this.resume();
    }
    if (action === "try-again" && state.status === "too-few-answers" && step?.kind === "role" && state.review) {
      for (const role of step.roles) team.availability.clear(engine.models(role).map(choiceKey));
      // The owner may have changed the models.
      state.review.who = this.reviewers(step).filter(r => !step.include?.[r.role] || state.answers[step.include[r.role]]);
      const current = state.review.who.map((r) => this.key(r));
      state.review.got = Object.fromEntries(Object.entries(state.review.got).filter(([key]) => current.includes(key)));
      state.unavailable = [];
      return this.resume();
    }
    if (action === "pass" && state.status === "round-limit" && (step?.kind === "role" || step?.kind === "discuss")) {
      if (step.kind === "role" && (step.fresh || step.command === "implement")) return this.end("stopped", "Review remains unresolved.");
      engine.notice(step.kind === "role" ? "You passed the review." : "You closed the discussion.");
      const generation = this.generation;

      if (step.kind === "role") await this.passed(step);
      // Stop may have come while the label was being set.
      if (!this.current(generation) || this.state !== state) return;
      this.advance();
      return this.resume();
    }
    const option = /^option:(\d+)$/.exec(action);
    if (option && state.status === "waiting" && state.waits === "ask" && step?.kind === "ask") {
      const chosen = step.options[Number(option[1])];
      if (!chosen) return;
      engine.owner(chosen.label, by);
      if (chosen.then === "stop") return this.end("done", "");
      if (step.command === "review-pr" && state.offered) this.fullConsent = state.offered;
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
      replyRole: state.replyRole,
      blocked,
      steps,
      round:
        state.review && step?.kind === "role"
          ? `round ${state.review.round} of ${step.rounds}`
          : state.talk && step?.kind === "discuss"
            ? `round ${state.talk.round} of ${step.rounds}`
            : "",
      unavailable: state.unavailable,
      tokens: plan || api ? parts.join(" · ") : unknown ? "tokens unknown" : "0 tokens",
      options,
      answers: Object.entries(state.answers).map(([key, yes]) => ({ key, yes: !!yes })),
      msg: state.msg,
      role: state.replyRole ?? (step?.kind === "role" ? step.roles[0] : step?.kind === "discuss" && step.who !== "chosen" ? step.who : undefined),
    };
  }

  /** The app is quitting: the command stays as it is on disk and shows as paused next time. */
  shutdown(): void {
    this.closed = true;
    for (const handle of this.running) handle.stop("quit");
  }
}
