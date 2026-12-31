---
title: Team acceptance criteria and test cases
summary: Acceptance criteria for projects, features, agents, fallbacks, memory, compaction and custom roles
owner: qa
feature: team
updated: 2026-12-23
verified: fbe2019
code: src/main/team/engine.ts, src/main/team/roles.ts, src/main/team/context.ts, src/main/team/compaction.ts, src/main/team/idle.ts, src/main/team/store.ts, src/main/team/skills.ts
---

# Team

Business rules: [../business/team.md](../business/team.md). AC numbers are local to this document.

## Acceptance criteria

| AC | BR | Given | When | Then |
| --- | --- | --- | --- | --- |
| AC-01 | BR-1 | No project | Owner creates a project with a name and local folder, then edits its brief | Project appears in the left panel with that folder and brief, no git required; `pnpm smoke:team` "4 roles" |
| AC-02 | BR-2 | A project with a new feature | Feature is opened | Four roles (`dev`, `design`, `qa`, `cybersecurity`) appear with the default models from Settings, and no `pentest` role |
| AC-03 | BR-3 | A role's **Agents** editor | Owner adds or reorders agents | One primary and at most three fallbacks, each once, only from `claude`, `codex`, `agy`, and `opencode-go/`, `anthropic/` or `openai/` through OpenCode |
| AC-04 | BR-4, BR-8 | `dev` has Claude primary and Codex fallback, Claude hits a limit | A call is made | Claude runs first, then Codex starts a new session from skill, `.AI/{role}/` memory, conversation and the record of the cut-off call, and finishes; different roles run at the same time, one role one call at a time |
| AC-05 | BR-5 | An agent is at its limit or failed | The role is called again | The unavailable agent stays out until reset, 15 minutes or **Try again**; with none left the role turns gray and the app waits for the owner while other roles keep working |
| AC-06 | BR-6 | A role's first call in a feature | Session starts | Skill text then `.AI/{role}/*.md` are sent, in name order, up to 60,000 characters; a resumed session gets neither again |
| AC-07 | BR-7 | A role has a long session and `.AI/{role}/` files | Owner presses **Compact** or **Compact all**, or the 55-minute idle / 60% rule fires | Role rewrites its memory, a new session starts from skill and memory, no second automatic compaction on failure; a `/compact` typed in chat goes to the CLI instead |
| AC-08 | BR-9 | A role has no documents folder in a project | Role's first run there | App asks to create the folder (or lets the owner choose one inside the project); every role is told the others' folders |
| AC-09 | BR-10 | A custom role with a documents folder and `.AI/{role}/` memory | Owner renames it | Documents folder keeps its name, memory follows the new name, sessions keep working |
| AC-10 | BR-11 | A role has a running session and its skill changed | Owner presses **Refresh skill** | Sessions are dropped and a new main session starts from the current skill, memory and conversation |

## Test cases

Run status: **not run** in this documentation pass (at `fbe2019`; no test results claimed).

| ID | Steps | Expected | Automated test / smoke |
| --- | --- | --- | --- |
| TC-01 | Create a project and feature; add primary plus three fallbacks, then a fifth | One primary and three fallbacks kept; fifth refused; only the four allowed sources | `test/team-engine.test.ts` "keeps a primary and at most three fallbacks, each once, from the four sources only" |
| TC-02 | Limit on primary, then send the same message | Falls through every fallback in order, new session from memory and progress record, waits when none left | `test/team-engine.test.ts` "moves to the first fallback when the primary reaches its limit…", "moves on at the first error…", "switches from a session another model left…"; `scripts/real-handoff.cjs` (golden path) |
| TC-03 | Write `.AI/{role}/context.md` and `.AI/{role}/notes.md`, call the role, then call it again | First prompt has skill then both files in name order; resumed prompt has neither | `test/team-context.test.ts` "context files", "a prompt with context" |
| TC-04 | Idle 55 minutes; separately reach 60% of window; then compact a cold or failed session | Compacts once, turns yellow, stops timer; no automatic retry on failure; button still compacts | `test/team-compaction.test.ts` "compacts a session that was idle for 55 minutes…", "compacts after a turn at 60%…", "turns gray on failure and does not retry by itself" |
| TC-05 | Add a custom role, rename it, then delete it | Documents folder stays on rename, memory follows the name; delete removes sessions and keeps `.AI` files | `test/team-roles.test.ts` "saves your roles and refuses names the app uses", "renames your role with its memory and documents folder…", "removes a role with its sessions, and keeps its .AI files" |
| TC-06 | Send a message to `dev`, `design` and `qa` at once; stop one | Different roles run at the same time, one role's calls in turn; Stop ends only that run | `test/team-engine.test.ts` "runs different roles at once, and one role's calls in turn", "Stop ends the run and drops the rest of that request"; `scripts/smoke-team.cjs` "two roles work at once", "one role stops alone" |
| TC-07 | Edit a role's skill in Settings, then press **Refresh skill** | Session cleared, new session starts with the current skill, memory and conversation | `test/team-roles.test.ts` "runs your role with its skill, and Refresh skill starts a new session from the skill as it is now" |
| TC-08 | Open **Agents** on a role with one model, then select other CLIs and add a fallback | First agent is Primary, in use; `opencode-claude` lists four Claude models, `opencode-openai` three OpenAI models, `opencode-go` five; second agent is Fallback 1 | `scripts/smoke-team.cjs` "the first agent is the primary, in use", "opencode claude lists the four Claude models", "a second agent is the first fallback" |

## Regression risk

`src/main/team/engine.ts` is shared by every chat, command step and handoff; changing agent selection or session resumption affects `chats`, `commands` and `smoke.md`'s golden path. `src/main/team/context.ts` and `compaction.ts` are also used by `team_ask` forks and `/my-doc`.
