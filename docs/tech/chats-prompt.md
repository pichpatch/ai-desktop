---
title: Team chat prompt
summary: What exactly a role is sent on each call: skill, context files, documents folders, conversation or what is new, record, handoff and task
owner: dev
feature: chats
updated: 2026-12-23
verified: fbe2019
code: src/main/team/prompt.ts, src/main/team/engine.ts, src/main/team/turns.ts, src/main/team/app.ts
---

# Team chat prompt

Business rules: [../business/chats.md](../business/chats.md) (owner: design).

## Purpose

Every role call sends the CLI one text prompt. A new session gets the whole picture (skill, memory, project, conversation); a resumed session gets only what is new. This page says what goes in, in which order, and why. Routing and the queue are in [chats.md](chats.md).

## Depends on

- [chats.md](chats.md): the queue call that builds the prompt (`Engine.call`).
- [team-memory.md](team-memory.md): context files in `{project}/.AI/{role}/`, compaction, `savePrompt`.
- [chats-questions.md](chats-questions.md): the team tools the prompt mentions.
- [clis-and-accounts.md](clis-and-accounts.md): how the prompt and session id reach the CLI.
- The app's copy of each role's skill in the skills folder (`{skillsDir}/{role}.md`).

## Where the code is

| Part | `path:symbol` |
|---|---|
| Prompt assembly | `src/main/team/prompt.ts:buildPrompt` |
| Conversation cut to size | `src/main/team/prompt.ts:conversation` |
| Unfinished work after a model change | `src/main/team/prompt.ts:handoffText` |
| Interrupted earlier task | `src/main/team/prompt.ts:interruptedText` |
| `Team:` lines for `agy` | `src/main/team/prompt.ts:TEAM_LINES` |
| Role file (skill + skills + documents + sub-agents) | `src/main/team/app.ts:TeamApp.engine` (`skills.roleFile`) |
| Documents section | `src/main/team/app.ts:TeamApp.documentsSection` |
| Context section | `src/main/team/context.ts:contextSection` |
| Inputs for a queue call | `src/main/team/engine.ts:Engine.call`, `Engine.where` |
| Inputs for topic, refresh and compaction turns | `src/main/team/turns.ts:Turns.fresh`, `Turns.mainLocked`, `Turns.compactLocked` |

## How it works

`Engine.call` resumes the slot's saved session only when its `key` equals the model's `choiceKey`; otherwise the call is fresh and `roleFile` is passed. `buildPrompt` joins these parts with blank lines:

| # | Part | Fresh session | Resumed session |
|---|---|---|---|
| 1 | ``You are `{role}` in the AI Desktop team.`` | yes | yes |
| 2 | Role file | yes | no |
| 3 | `## Your context` (`contextSection`) | yes | no |
| 4 | `## Project`: name, directory, brief | yes | no |
| 5 | "The team's files for this session are in {sessionDir}." | yes | no |
| 6 | `## Conversation so far` | all messages the role can see | — |
| 6 | `## New since your last turn` | — | visible messages after `seen`, not the role's own |
| 7 | `## Your own record`: last task and answer | if a record with a response exists and this is not a handoff or interrupt | no |
| 8 | `## Unfinished work to continue` | if `job.handoff` | if `job.handoff` |
| 9 | `## You were interrupted` | if `job.cut` | if `job.cut` |
| 10 | `## Your task now, from {who}` | yes | yes |

**Role file** (`skills.roleFile(role, cli)`), in order:
1. The role's skill: `{skillsDir}/{role}.md`, rebuilt by `TeamApp.buildRoles` first (an error there stops the call).
2. `Catalog.section(role, cli)`: installed skills given to this role on any AI or on this CLI.
3. `## Documents in this project`: the role's documents folder, the other roles' folders, and `DOC_TEMPLATE` (the front matter every document starts with).
4. `## Sub-agents`: the role's sub-agents and when to use each; none on `agy`.

**Context section**: the Markdown files in `{project}/.AI/{role}/` (`readContext`), with the log format (`LOG_FORMAT`, file `context.md`). If that folder is reached through a link it is not read, and the role is told not to use it. Details in [team-memory.md](team-memory.md).

**Conversation** (`conversation`): only `kind: message` entries (app notices are never sent) that pass `visibleTo` for the role, written as `[{from}] {text}`, or `[{from}, {name}] {text}` for a person who came in with a name. The newest that fit in `CHAT_MAX` = 60,000 characters are kept; if older ones are left out a line says how many and that they are in `conversation.yaml`. A resumed session's session record `seen` is the chat length when the last prompt was built, so the "new" part is everything after it.

**The task part** is `job.request` with lines put before it, each only when it applies:
- `Turns.openLine`: after a compaction, the topics and assumptions still open for the role.
- `documentsNote`: the documents section again, on a resumed session (folders may have changed).
- `buildPrompt`, for your messages only: "## How to answer the owner" (about 10 lines, one question at a time, choices with the recommended one first).
- `Engine.where`, for your message in the feature or project chat: "## Where this was said", the thread's first message when replying in a thread, in the project chat "write documents only in your own documents folder", then either "The message is for you: answer it." or, for a look call, who was named (or that `dev` takes what is not clearly another role's, followed by the one-owner list of `ownership`) and "If it is not your task, do no work: call team_react with `eyes`, then reply with only `not related`."
- `{who}` is "the owner" (`you`), "a command the owner started" (`command`), "the app" (`app`), or the role name.

**Handoff part** (`handoffText`): files changed, commands run and last message from the role's `{role}.yaml` record (only when that record is for the same request and not `done`), then `gitState`: branch, `git worktree list`, `git status --porcelain --untracked-files=all`, `git diff --no-ext-diff --no-textconv HEAD`. Outside a git folder `gitState` is empty.

**Interrupted part** (`interruptedText`): the earlier request, its files and commands, and "Do not continue the earlier task unless asked. Its changes are still in place."

**Report calls**: after roles a role asked have answered, its task is `REPORT` ("The roles you asked have answered; their replies are above. Continue your task..."). Their replies reach it through part 6. A refused `Team:` line comes back as a task from `app` listing what was refused.

**`agy`**: it cannot be given the team tools for one run, so `TEAM_LINES` is appended to the prompt. It tells the role to end its reply with `Team: {"tool":...}` JSON lines; `teamLines` reads them back out of the reply.

**Other turns that build a prompt:**
- `Turns.fresh` (topic turn on a role with no session, Refresh skill): role file, context, project, the role's visible conversation, task from `app`.
- `Turns.compactLocked` and `Engine.changeModels` seed a new session with role file and context but an empty conversation; the request says to continue from the context files and reply `ok`/`ready`.
- A resumed topic turn sends only `Topic {id}: {message}`, after `openLine` if compacted. A fork's first turn starts with a consultant header (read-only, no asking other roles).
- `/discuss` calls run without team tools, so no `team_react` is offered.

**Run options passed with the prompt** (`Engine.call`): `cwd` is the project folder or the command's checkout; `extraDirs` are the session folder and the skills folder; `team` carries the tool socket and token; `thread` and `dm` go with it.

## Rules in code

- A resumed session is never sent its role file or its own replies again -> `src/main/team/prompt.ts:buildPrompt`, `src/main/team/engine.ts:Engine.call`
- A session made by another model is not resumed -> `src/main/team/engine.ts:Engine.call` (`record.key === key`)
- App notices are never sent to roles -> `src/main/team/prompt.ts:conversation`
- A role sees only open-chat entries, its own private chat, and entries it wrote or is addressed by -> `src/main/team/mentions.ts:visibleTo`
- Conversation is capped at 60,000 characters, newest kept -> `src/main/team/prompt.ts:CHAT_MAX`
- A handoff shows the cut-off record only when it is for the same unfinished request -> `src/main/team/engine.ts:Engine.call`
- Context reached through a link is not used -> `src/main/team/context.ts:contextSection`
- `agy` gets written team lines instead of tools -> `src/main/team/engine.ts:Engine.call`, `src/main/team/turns.ts:Turns.once`

## Data

- Reads: `conversation.yaml`, `config.yaml` (`sessions[slot].seen`, `compacted`), `{role}.yaml` (`Progress`) in the session folder; `{skillsDir}/{role}.md`; `{project}/.AI/{role}/*.md`; the documents folders setting (`Store.docsFolders`).
- Writes before the run: `{role}.yaml` with `status: running` and the record carried over from a handoff.
- Shapes are in [chats.md](chats.md#data).

## Tests

- `test/team-engine.test.ts`: `buildPrompt`, `conversation`, `handoffText`, `interruptedText`.
- `test/team-channels.test.ts`: `Engine.where` text for named and look calls.
- `test/team-context.test.ts`: `contextSection`, `savePrompt`.
- `test/team-agy.test.ts`: `TEAM_LINES` and `teamLines`.
- `test/team-sessions.test.ts`: `Turns.fresh`, `openLine`, topic and compaction prompts.

## Known gaps

- `docs/plan.md` says a fresh session gets the conversation "compressed at a size limit"; code leaves out older messages and points to `conversation.yaml`.
- `docs/plan.md` says the handoff includes `git status` and `git diff`; code also adds the branch and worktree list, and nothing outside git.
- The documents section is in the role file and again in the task on every resumed call, so a long-running session holds many copies.
- `TeamApp.buildRoles` runs every time a role file is built (each fresh call). Unknown: its cost on a large skills folder.
