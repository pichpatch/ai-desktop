---
title: Command run engine
summary: How a typed command runs: steps, review rounds, discussions, questions to the owner, branches and PRs, git and gh calls, stop and resume
owner: dev
feature: commands
updated: 2026-12-23
verified: fbe2019
code: src/main/team/command-run.ts, src/main/team/consult.ts, src/main/team/discuss.ts, src/main/team/github.ts, src/main/team/endings.ts
---

# Command run engine

Business rules: [../business/commands.md](../business/commands.md) (owner: design).

## Purpose

Runs one command in a feature session, step by step, until it is done, stopped, or waits for you. The app's code decides what happens next; models only write, review, and answer yes or no. All progress is saved, so a command cut by a quit resumes as paused. The command file format is in [commands.md](commands.md).

## Depends on

- [commands.md](commands.md): `flatten`, `loadCommands` and the step types.
- [chats.md](chats.md): the `Engine` queue that runs a role's request (`request`, `result`, `resume`, `cancel`), notices, and the step bar.
- [clis-and-accounts.md](clis-and-accounts.md): `deps.run`, `deps.ready`, availability marks and fallbacks.
- [skill-index.md](skill-index.md): role files (`deps.skills.roleFile`), `BUILDER` (= `dev`, the role a command asks its own questions), `allRoles`.
- The owner's `git` and `gh` (signed in, GitHub remote). The app never reads a token.

## Where the code is

| Part | `path:symbol` |
|---|---|
| Runner, one per session | `src/main/team/command-run.ts:CommandRunner` |
| Start, merged notice, resume a stopped `/implement` | `CommandRunner.start`, `CommandRunner.cannotStart` |
| Step loop | `CommandRunner.drive`, `CommandRunner.skips`, `CommandRunner.advance` |
| Label gate | `CommandRunner.gate` |
| Branch checkout | `CommandRunner.checkout`, `CommandRunner.onDefaultBranch` |
| Writing step | `CommandRunner.work`, `CommandRunner.ask` |
| Review rounds and fixes | `CommandRunner.review`, `fixers`, `fix`, `passed`, `prHead` |
| One model in its own checkout | `CommandRunner.turn`, `src/main/team/consult.ts:consult` |
| Discussion | `CommandRunner.discuss`, `participants`; `src/main/team/discuss.ts:distinctModels`, `chosenModels`, `assignedRoles` |
| Pentest target check | `src/main/team/discuss.ts:targetOf`, `CommandRunner.targetAllowed` |
| Your replies and buttons | `CommandRunner.message`, `CommandRunner.act`, `CommandRunner.view` |
| Reply lines read | `src/main/team/endings.ts:verdictOf`, `needsOwner`, `numberOf`, `partsOf`, `yesOrNo`, `isPending` |
| git and gh | `src/main/team/github.ts:hub`, `programRunner` |

## How it works

```mermaid
flowchart TD
  T[You type /name input] --> S[start: checks, state saved]
  S --> D{drive loop}
  D -->|target not allowed| W[waiting]
  D -->|gate| G[label check]
  D -->|branch step| C[checkout]
  D -->|when false| K[skip]
  D -->|ask| W
  D -->|discuss| R[rounds until all accept]
  D -->|role| X[work or review]
  X -->|Needs owner / question| W
  W -->|your reply or button| D
  D -->|no step left| F[finish: done]
```

**Start.** `start` loads commands, refuses an unknown or refused one, and refuses while another command is active. `cannotStart` needs at least 2 distinct models for a role-named discussion, 2 registered models for `discuss: chosen`, and `hub.missing` (git repo with a commit, GitHub remote, `gh auth status`) for any command about an Issue, a PR or a branch. Input `#N` or a GitHub URL sets the Issue or PR. For `takes: pr`, words may follow the number; elsewhere the whole input must be the number (optionally `review only`). With no input the command waits for it.

**Special starts.** `/implement merged #N` checks the PR is merged and not a fork, moves its closed Issues from `in-progress` to `waiting-to-deploy`, and asks `dev` to clean up its own clean worktree. `/implement #N` after a stopped `/implement` of the same Issue that still has its checkout and is `in-progress` resumes that run.

**Conditions.** `no-issue` and `linked-issue` follow whether an Issue is known. Other conditions are asked of `dev` once ("Answer with yes or no on the last line"); an answer whose last line is neither yes nor no makes the command wait (`waits: "yesno"`, `CommandRunner.askOwner`) until you type yes or no. The step bar can flip `ui`, `sensitive`, `new-layout`, `frontend`. A `## Security` section with `SEC-` lines sets `sensitive`.

**Gate (`/implement`).** With no Issue the gate is skipped. With `ready-to-implement` or `in-progress`, the body must have `AC-` lines; `ready-to-implement` becomes `in-progress`. Otherwise `/implement` stops. For other gated commands the `otherwise` steps and a "Continue?" ask are put in front.

**Branch work.** A branch step gets one shared checkout at `{sessionDir}/worktrees/{run}-work`. For an Issue or brief: `hub.newBranch` makes `ai-desktop/{issue-N|brief|name}-{run[0..6]}` from `origin/{default}`. For a PR: `hub.openBranch` makes a detached checkout of `origin/{branch}`; a fork PR or a PR from the default branch ends the command. Roles in that checkout are told never to push to the default branch, merge or deploy.

**Who pushes and opens the PR.** In `/implement` and `/my-doc` only the last `qa` step pushes and opens the PR, ready for review, with `Closes #N` and the line `ai-desktop-run: {run}`, ending its reply with `PR: #N`. Earlier steps and fixers commit without pushing. In a fresh review of a PR (`/review-pr`), the fixer `dev` pushes with `git push origin HEAD:{branch}`. The app finds a lost Issue or PR number by searching the last 30 for the run line (`hub.findIssue`, `hub.findPr`).

**Writing step (`work`).** Each role of the step runs in turn through the engine queue (`ask`), in the shared checkout when the step is a branch step. `/issue` must end with `Issue: #N`; without one the command waits for the number. With no Issue, `dev`'s confirmed brief is kept and given to later roles.

**Review rounds (`review`).** Reviewers: with `fresh`, each role's current model, filtered by `include`; with `all`, every model of the role; else the role through the queue. `fresh` or `all` reviewers run in parallel, each in its own detached checkout `worktrees/{run}-{n}` (in turns in the project folder when it has no commit). A fresh reviewer starts a new session every round. Each round collects `Verdict: accept` or `Verdict: concerns` (asked again once if missing). All accept: the step passes. Concerns: fixers run (the step's `fixer`, or for `owner-of-part` the owner of each `Part:` from `PART_OWNER`), then a new round. After `rounds` rounds with concerns, `dev` reports to you and the status is `round-limit`.
- A fresh Issue review needs no `Pending:` part left. If the body changes during a round, or there are concerns, `ready-to-implement` goes back to `draft`. On pass the app sets `ready-to-implement`.
- A fresh PR review needs a brief and `AC-` lines on the PR or its Issue. It reviews only the pushed PR head (`prHead`): the PR must be from the work branch, close the Issue, and have no unpushed commits; otherwise the command waits for you to push and press **Continue**. A new head clears the verdicts. On pass `accepted` = that head.
- Input ending in `review only` ends after the first round with no fixes or label changes.

**Full test (`/review-pr`).** At the `ask` step, the PR head must equal `accepted` and have nothing unpushed, else the command stops. A draft PR is marked ready. **Run full test** gives consent for that one head; the `once` `qa` step runs once. `Verdict: concerns` adds a `dev` step to fix, rerun failed cases, push, and note it in the PR.

**Discussion (`discuss`).** Participants: all models of the named role, or models you pick by letter (`a c:qa`, at least 2). For an Issue topic `dev` assigns roles. Brainstorm models speak in parallel; a role discussion (or a project with no commit) takes turns. Each model runs through `consult` in its own checkout, told not to edit, commit or push. Round 1 ends with concerns; later rounds end when all accept or at `rounds`. `dev` sums up every round. Fewer than 2 answers gives `too-few-answers`.

**`consult`.** One named model, no fallback. Skips a model marked unavailable or not ready; retries once; a limit marks it until the reset time (at least 1 minute) or 15 minutes; two failures mark it 15 minutes.

**Questions to you.** A reply ending `Needs owner: reason` (or `Verdict: blocked`/`disagree`, `Result: waiting for user|blocked|partly done`, or a last line `blocked`) makes the command wait; your next plain message (not starting with `@`, not in a thread) goes back to that role. Waits: `input`, `number`, `pr`, `owner`, `ask`, `ceiling`, `target`, `participants`.

**Pentest target.** Before any step of a `takes: target` command (or a `cybersecurity` discussion), `targetOf` must read one host or URL. `127.0.0.1` and `::1`, as typed, are local. `localhost`, `*.localhost` and `*.test` are names a hosts file can point anywhere, so each is local only when every address it resolves to is loopback (`discuss.ts:loopbackOnly`, 3-second limit, fails closed), so a hosts-file entry pointing elsewhere is not. Anything else waits until you type exactly `yes {target}`. That yes is not saved. Before the test runs, the app adds `.pentest/` to the project's `.gitignore` if it is missing (`CommandRunner.ignorePentest`), and stops the command when it cannot.

**Buttons (`act`).** Stop (kills runs, keeps files and the branch checkout), Pause, Resume, Continue (after `owner` or `ceiling`; ceiling resets the run count), Try again and Choose again (after `too-few-answers`), Pass (after `round-limit`; refused for fresh reviews and `/implement`, which stop instead), the ask options, Close (only after the end).

**End.** `finish` marks this run's own reviewed PR ready if its head is still the accepted one. `end` removes review checkouts; the branch checkout is removed only when done and clean, else kept and named.

## Rules in code

- Only your typed message starts a command -> `TeamApp.send`, `CommandRunner.start`.
- At most 60 agent runs per command before you confirm -> `MAX_COMMAND_RUNS`, `CommandRunner.mayStart`.
- A saved state the app could not have written is dropped -> `sound`.
- Agents never work on a fork PR or a default-branch PR -> `CommandRunner.checkout`, `onDefaultBranch`.
- A PR review reviews only the pushed head; a new head needs new verdicts -> `CommandRunner.prHead`, `review`.
- The full test runs once, only on the accepted head, only after you chose it -> `CommandRunner.work`, `act`.
- The app never merges; it sets labels, marks a PR ready, and creates a missing label -> `src/main/team/github.ts:hub`.
- Branch names from GitHub must look like branch names -> `hub` (`safe`).
- A non-local pentest target needs `yes {target}` every run -> `targetOf`, `targetAllowed`, `message`.
- `git` and `gh` run without a shell, with prompts off and a 60 s timeout -> `programRunner`.

## Data

In `~/.ai-desktop/{project}/{session}/`:
- `command.yaml`: the `State` (run id, name, flat `steps`, `at`, `status`, `waits`, `why`, `issue`, `pr`, `gate`, `work` `{path, branch, own}`, `accepted`, `review`, `talk`, `sessions`, `answers`, `runs`, `tokens {plan, api, unknown}`, `worktrees`).
- `command-{run}.log`: JSON lines `{at, event, command, step, role, model, round, reason}`, no prompt or reply text, mode 600.
- `tokens.yaml`: last running total per CLI session.
- `worktrees/{run}-work` (shared branch checkout), `worktrees/{run}-{n}` (one per review or discussion model).

## Tests

- `test/team-command-run.test.ts`: `/issue`, `/review-issue`, start, stop, ceiling, records.
- `test/team-implement.test.ts`: `/implement`, `/review-pr`, `/my-doc`.
- `test/team-discuss.test.ts`: `/brainstorm`, `/pentest`, target parsing.
- `test/team-review-fixes.test.ts`, `test/team-parse.test.ts`, `test/team-commands.test.ts` (git and gh), shared fake in `test/command-harness.ts`.

## Known gaps

- The full-test consent (`fullConsent`) is kept in memory only: after a restart the `once` step stops with "Full test needs explicit confirmation".
- `consult` tells every model not to edit, commit or push, but runs use the CLIs with all permissions; only `agy` gets deny rules (`docs/sessions.md`). Keeping to the pentest target and undoing changes rest on the skills.
- The default `/implement` has no fresh PR review step, so `codeReviewed` stays false and `finish` never marks its PR ready; `qa` opens it ready itself.
- An unreadable yes/no is no longer a gap: it waits for you (owner decision, 2026-12-23).
