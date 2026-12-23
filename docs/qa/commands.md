---
title: Commands acceptance criteria and test cases
summary: Acceptance criteria for workflow commands, their step bar and the Commands screen
owner: qa
feature: commands
updated: 2026-12-23
verified: fbe2019
code: src/main/team/commands.ts, src/main/team/command-run.ts, src/main/team/discuss.ts, src/main/team/github.ts, src/renderer/commands.ts
---

# Commands

Business rules: [../business/commands.md](../business/commands.md); full command rules in Issue #2. AC numbers are local to this document.

## Acceptance criteria

| AC | BR | Given | When | Then |
| --- | --- | --- | --- | --- |
| AC-01 | BR-1 | Owner typing in a chat | Types `/` or includes a command in an agent's reply | `/` lists the eight commands; only the owner's own message starts a command; an unknown command, a second concurrent command and a command in a reply start nothing |
| AC-02 | BR-2 | A git project with a GitHub remote and signed-in `gh` | Owner runs `/issue`, `/review-issue`, `/implement`, `/review-pr`, `/brainstorm`, `/my-doc` or `/pentest` | Each runs its defined steps with a step bar; `/issue` drafts and reviews an Issue; `/implement` and `/review-pr` push no default branch and merge nothing; a missing remote or `gh` is named before any role runs |
| AC-03 | BR-3 | A built-in or custom command file | Owner edits, copies, adds, resets or deletes it on the Commands screen | Valid YAML loads and shows its steps; a refused save names the line; unsaved changes ask before leaving; custom files live in `~/.ai-desktop/commands/` |
| AC-04 | BR-4 | `/implement` or `/my-doc` on a git project | Command starts | Roles work on a new branch in a separate checkout; nothing merges; a stopped command resumes from the same feature and Issue number; a fork or default-branch PR is refused |
| AC-05 | BR-5 | `/my-doc` or `/my-doc payment` | Command runs | `design` first, then `dev`, `cybersecurity` and `qa`, each rewriting its own documents with the template and today's `updated`; `qa` opens one PR; no code changes |
| AC-06 | BR-6 | A review step of `/review-issue` or `/review-pr` | Each new head is reviewed, or a fix is added | Fresh verdicts per head, three total rounds limit; review sends concerns to every affected owner; `/review-pr` marks a draft PR ready for review and offers one optional full test on that head |
| AC-07 | BR-7 | `/pentest` with a local target, then a remote target | Command starts, app restarts | Local names (`localhost`, `127.0.0.1`, `::1`, `*.localhost`, `*.test`) start at once; another target needs a typed yes naming it, again after restart; findings become draft Issues |
| AC-08 | BR-8 | A command reaches a question, `Needs owner:`, 60 agent runs, too few answers, round limit or no model | Command pauses | App waits for the owner, sends a macOS notification when not in front; **Continue**, **Pause**, **Stop** and **Close** behave as labelled and the log holds no prompt or reply text |
| AC-09 | BR-9 | GitHub commands | Command runs | Uses `git` and `gh`; labels containing spaces are renamed where needed; `/implement merged #11` verifies PR 11 before moving linked Issues to `waiting-to-deploy` |

## Test cases

Run status: **not run** in this documentation pass (at `fbe2019`; no test results claimed).

| ID | Steps | Expected | Automated test / smoke |
| --- | --- | --- | --- |
| TC-01 | Type `/`; then run `/issue` in a folder without git; then try a command inside an agent reply | Eight commands listed; folder without git named; unknown command, second command and reply command start nothing | `test/team-command-run.test.ts` "IT-04 starts nothing for an unknown command, a second one, or /implement in a reply"; `scripts/smoke-team.cjs` "/ lists the commands", "a folder without git is named" |
| TC-02 | Run a custom `/note` with one role then an `ask` step; click its option then **Close** | Step bar shows the role with ✓ and the question; option ends the command; Close hides the bar | `scripts/smoke-team.cjs` "step bar waits for you", "the option ends the command", "Close hides the step bar" |
| TC-03 | On Commands screen, save YAML with an unknown role, then valid YAML, Copy, Delete, edit a default and Reset | Error names the line; valid file saved and copied; own command deleted; default changed then restored | `test/team-commands.test.ts` "lists defaults and yours, resets a default…", "refuses unknown top keys and a name that is not the file's"; `scripts/smoke-team.cjs` "a refused save names the line", "leaving unsaved changes asks", "a new command is saved", "a default can be changed", "and reset" |
| TC-04 | Run `/my-doc` then `/my-doc payment` | `design`, `dev`, `cybersecurity`, `qa` in order on a new branch, `qa` opens PR, feature filter passed, no GitHub refuses to start | `test/team-implement.test.ts` "has each role rewrite its documents on a new branch, then qa open the PR", "passes the feature you name, and does not start without GitHub" |
| TC-05 | Run `/implement` on a ready Issue with SEC- lines, then `/review-pr` with a moved head and a fix | `design` → `dev` → `qa` → `cybersecurity` → PR ready; `cybersecurity` included automatically; fresh reviewers recheck the moved head; three rounds stop further review | `test/team-implement.test.ts` "orders design, build, test and the PR, in the branch checkout", "has cybersecurity review before the PR…", "rechecks a moved head with fresh reviewers before marking ready", "runs fresh reviews after a fix and stops after three total rounds" |
| TC-06 | Reach the 61st run, quit during a command, then resume; inspect `command-{run}.log` | Waits at 61, resumes at the same step without redoing finished steps, log has events only and no prompt or reply text | `test/team-command-run.test.ts` "IT-12 waits before the 61st run and restarts the count on Continue", "IT-05 is paused after a quit and resumes at the same step…", "logs the listed events without any prompt or reply text…" |
| TC-07 | Run `/brainstorm` with two models to agreement, then to three rounds; run `/pentest` on a remote target, restart, run again | Two summaries, stops after three rounds without agreement; remote target waits for typed yes each time | `test/team-discuss.test.ts` "IT-16 runs 2 rounds with 2 summaries…", "stops after 3 rounds without agreement; you close it", "IT-17 runs no model on a remote target before the typed yes naming it", "asks for the yes again after a restart…" |

## Regression risk

`src/main/team/command-run.ts` and `commands.ts` are used by every workflow command and by Sync from the skills folder; `src/main/team/github.ts` is also called by `/implement merged` and `/review-pr`.
