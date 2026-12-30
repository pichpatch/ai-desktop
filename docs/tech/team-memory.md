---
title: Role memory and compaction
summary: How a role keeps its memory in .AI/{role}/*.md, and when and how the app compacts its session
owner: dev
feature: team
updated: 2026-12-23
verified: fbe2019
code: src/main/team/context.ts, src/main/team/compaction.ts, src/main/team/idle.ts, src/main/team/turns.ts, src/main/team/engine.ts, src/main/team/app.ts
---

# Role memory and compaction

Business rules: [../business/team.md](../business/team.md) (owner: design).

## Purpose

Each role keeps its own memory as Markdown files in the project folder. A new session of the role, on any AI, starts from its skill and these files. Compaction asks the role to rewrite the files, then starts a new session from them. The app compacts by button, after 55 idle minutes, or when the context reaches 60% of the model's window.

## Depends on

- [chats.md](chats.md): the turns that count as activity and carry the context size.
- [clis-and-accounts.md](clis-and-accounts.md): the CLIs that run the save and seed turns, and the context window per model.
- [chats-questions.md](chats-questions.md): an open topic fork blocks compaction and pauses the idle timer.
- `git` on the PATH: tracked files in `.AI/{role}/` are left out.
- `~/.ai-desktop/skills/compact.md` (optional): what compaction must keep; else `src/main/team/engine.ts:DEFAULT_COMPACT`.
- Electron `powerMonitor` `resume` event: `src/main/team/ipc.ts` calls `src/main/team/app.ts:TeamApp.powerResumed`.

## Where the code is

| Part | `path:symbol` |
| --- | --- |
| Memory folder | `src/main/team/context.ts:contextDir` |
| Reading files for a prompt | `src/main/team/context.ts:readContext` |
| Prompt section of a new session | `src/main/team/context.ts:contextSection` |
| Log format (headings) | `src/main/team/context.ts:LOG_FORMAT` |
| "Rewrite your files" prompt | `src/main/team/context.ts:savePrompt` |
| Link check | `src/main/team/context.ts:linkedContext` |
| Files that move with a role rename | `src/main/team/context.ts:ownFiles` |
| Idle timer | `src/main/team/idle.ts:IdleTimers` |
| States, 60% rule, alert, lock | `src/main/team/compaction.ts:Compactor` |
| The compaction run | `src/main/team/turns.ts:Turns.compact` |
| Compact button | `src/main/team/engine.ts:Engine.compact` |
| Compact all | `src/main/team/engine.ts:Engine.compactAll` |
| Refresh skill | `src/main/team/engine.ts:Engine.refreshSkill`, `src/main/team/turns.ts:Turns.refresh` |
| New | `src/main/team/engine.ts:Engine.newSession` |
| Typed `/compact` | `src/main/team/app.ts:TeamApp.send`, `src/main/team/engine.ts:Engine.typedCompact`, `src/main/team/turns.ts:Turns.typed` |
| Change of AI or account | `src/main/team/engine.ts:Engine.changeModels` |
| Open topics after compaction | `src/main/team/turns.ts:Turns.openLine` |

## How it works

**Reading the memory.** `contextSection` is added to the prompt of every new session, after the role file. It holds `LOG_FORMAT` and the text of `readContext`. `readContext`:
- returns "" when `.AI` or `.AI/{role}` is a link or not a folder;
- takes `*.md` names in the folder, sorted, that are regular files (not links), not empty;
- in a git work tree, drops files git tracks (`untracked`); when git fails, drops all;
- adds whole files until 60,000 characters (`CONTEXT_MAX`); a file that does not fit is named in a "Too long to send" line, and later smaller files can still fit.
If any entry in the folder is a link, `contextSection` sends only a line saying the folder is not used. A resumed session gets no skill and no files again.

**Compaction** (`Turns.compactLocked`, under the role's lock, same on every AI):
1. Refused if the role has no session for its current model, or the folder is linked.
2. The old session gets `savePrompt` (rewrite the files, keep `context.md` as a log, plus the `compact.md` instruction, reply `saved`). This run has no team tools.
3. If the run fails, has no reply, or `readContext` is then empty: failed, the old session stays.
4. A new session starts from `buildPrompt` with an empty chat. The chat is not sent again.
5. The new session ID is stored with `compacted: true`. The next turn of the role starts with `openLine`: its open topics and open assumptions, once.

**States** (`SessionState`, one `Entry` per role):

```mermaid
stateDiagram-v2
  idle --> working: begin (turn starts)
  working --> idle: end (turn ends, timer touched)
  idle --> compacting: compact (button, idle, limit)
  compacted --> compacting: compact (button only)
  cold --> compacting: compact (button only)
  failed --> compacting: compact (button only)
  compacting --> compacted: ok
  compacting --> failed: error
  idle --> cold: timer fires after cache time
  compacted --> working: next turn
```

Dots: idle green with countdown, working and compacting red, compacted yellow, cold green without countdown, failed gray.

**Idle timer** (`IdleTimers`). One per role and feature. Deadline = last activity + 55 minutes (`IDLE_MS`), from a stored timestamp, never a counter. `touch` re-arms one `setTimeout`. `fire` re-arms if the timer fired early. It fires once, then the key is stopped until the next activity. If more than 60 minutes (`CACHE_MS`) passed since the last activity, the session goes `cold` and is not compacted. `pause` while a turn runs or a fork is open; `stop` after a compaction or failure. `recheck` after the Mac wakes. The window computes the countdown from `deadlineAt`.

**Activity.** `Compactor.end` after a turn touches the timer: queue turns, topic turns (`Engine.mainTurn`), typed `/compact`, Refresh skill. `forkClosed` touches it when the last fork closes and the role is not busy.

**60% rule.** In `Compactor.end`, when no fork is open and `tokens * 100 >= 60 * window`, a `limit` compaction is queued with `setTimeout(0)` so the engine can store the turn's session first. The window starts at 200,000 and is set from `Engine.windowOf` before each turn.

**Alert.** After a successful compaction, if the percent is still >= 60, `deps.alert` names the role and percent. No retry. A failed compaction alerts with the error and never retries.

**Single flight.** `Compactor.blocker` refuses when compacting, working, or a fork is open. Automatic runs (`idle`, `limit`) need state `idle`. The button also works on `compacted`, `cold` and `failed`.

**Compact all.** `Compactor.compactAll` takes the four roles that have an entry, compacts only those in `idle`, two at a time, and the engine posts "Compact all: N compacted, N skipped, N failed". Only the feature's button exists.

**Refresh skill.** `Engine.forget` drops the role's sessions (refused while busy), then `Turns.refresh` starts a new session from the role file as it is now, the context files and the conversation. Nothing is saved first. The record is marked `compacted`.

**New.** `Engine.newSession` drops the sessions; the next call starts fresh. `Engine.newInfo` lists open topics and assumptions for the window's confirmation.

**Typed `/compact`.** A message matching `^/compact(\s|$)` goes to `Engine.typedCompact`: to the role of the private chat, else `dev`, as typed, with slash commands on. Claude compacts its own session; other CLIs read it as text. Context files are not touched. It still runs `begin`/`end`, so it counts as activity.

**Change of AI or account.** `Engine.changeModels` runs `savePrompt` on the old session, requires files to exist after it, then seeds the new AI from `buildPrompt` with an empty chat. The same model on the same AI and account keeps the session.

**Restart.** `sessions.yaml` holds `activity`. On load `Compactor.restore` re-arms each timer from `at`; a `failed` one stays failed and is not armed; Codex `tokens` are dropped.

## Rules in code

- Memory lives in `{project}/.AI/{role}/`, read from the project folder even when a command uses its own checkout -> `context.ts:contextDir`, `turns.ts:Turns.once` (`cwd: ctx.project.directory`).
- Linked folders or files are never read or written -> `context.ts:linkedContext`, `context.ts:files`, `turns.ts:Turns.compactLocked`.
- Git-tracked files are not sent -> `context.ts:untracked`.
- At most 60,000 characters are sent -> `context.ts:CONTEXT_MAX`.
- A compaction that leaves no readable file fails and keeps the old session -> `turns.ts:Turns.compactLocked`.
- No compaction while working, compacting or with an open fork -> `compaction.ts:Compactor.blocker`.
- Automatic compaction only from `idle` -> `compaction.ts:Compactor.blocker`.
- Idle deadline 55 minutes; cache cold after 60 -> `idle.ts:IDLE_MS`, `idle.ts:CACHE_MS`.
- 60% rule after a turn, never mid-turn -> `compaction.ts:Compactor.end`.
- Alert at 60% after compacting, no second compaction -> `compaction.ts:Compactor.compact`.
- No automatic retry after failure -> `compaction.ts:Compactor.compact`, `compaction.ts:Compactor.restore`.
- Compact all: two at a time, idle only -> `compaction.ts:Compactor.compactAll`.
- New and Refresh skill refused while the role is busy -> `engine.ts:Engine.forget`.
- Typed `/compact` is passed through untouched -> `app.ts:TeamApp.send`, `turns.ts:Turns.typed`.

## Data

- `{project}/.AI/{role}/*.md`: written by the role. `context.md` is a log with headings `## Purpose`, `## Confirmed`, `## Agreed`, `## Required`, `## Notes`, `## Debt`, `## Postponed`, `## Open`, `## Look up` ([look-back.md](look-back.md)); a role may add its own.
- `~/.ai-desktop/{project}/{feature}/sessions.yaml`: `activity: { {role}: { at, stopped, tokens?, window?, failed? } }` (`compaction.ts:Saved`).
- `~/.ai-desktop/{project}/{feature}/config.yaml`: `sessions.{role}` with `key`, `id`, `seen`, `compacted?`, `total?`.
- `~/.ai-desktop/windows.yaml`: context window per model, as the CLI reported it.
- `~/.ai-desktop/skills/compact.md`: optional compaction instruction.

## Tests

- `test/team-context.test.ts`: folder, reading, limits, links, tracked files, prompts.
- `test/team-idle.test.ts`: deadlines, early fire, cold, restore, recheck.
- `test/team-compaction.test.ts`: states, 60% rule, alert, lock, compact all, restore.
- `test/team-sessions.test.ts`: compaction runs, typed `/compact`, `openLine`, New.
- `test/team-roles.test.ts`: Refresh skill, `ownFiles`.

## Known gaps

- sessions.md 4.2 says Codex and OpenCode report no context size, so the 60% rule does not apply to them; section 7 says Codex's size is read from its input count. `Compactor.end` applies the rule to any CLI that reports `context`. Unknown: which CLIs report it today.
- sessions.md 7 still says compaction goes through Claude's `/compact`; the code compacts the same way on every AI (section 0 is right).
- sessions.md 0 does not say git-tracked files in `.AI/{role}/` are skipped. A role whose only file is tracked fails every compaction ("it wrote no file").
- sessions.md 3 says `new` "starts a fresh one"; the code only drops the sessions and waits for the next call (section 0 is right).
- sessions.md 4.1: idle timers of features not opened since app start do not run (only engines that exist have a `Compactor`).
- sessions.md 4.2: the CLIs' own auto-compact is not raised or turned off, so a CLI may compact first.
- sessions.md 4.4: `compact all` exists only per feature, not per project or app.
- sessions.md 4.1 says a command waits during a compaction. `Compactor.begin` ignores a turn that starts while `compacting`, so that turn is not shown as working. Unknown: whether every caller then waits on the per-role lock (`deps.lock`) before running.
- `Compactor.compactAll` skips roles with no entry in this run of the app, without counting them.
- A sleeping Mac between 55 and 60 minutes past activity still compacts on wake; only past 60 minutes is it `cold`.
