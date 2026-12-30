---
title: Team chat
summary: How the owner's messages reach roles, who runs next, the @ chain and its limits, threads, private chats, reactions, fallback models and reply endings
owner: dev
feature: chats
updated: 2026-12-29
verified: fbe2019
code: src/main/team/engine.ts, src/main/team/turns.ts, src/main/team/mentions.ts, src/main/team/reactions.ts, src/main/team/endings.ts, src/renderer/team.ts, src/renderer/markdown.ts
---

# Team chat

Business rules: [../business/chats.md](../business/chats.md) (owner: design).

## Purpose

Each feature has a chat, and each project has one project chat. Every role reads them: roles named with `@role` must answer, the others answer or react with 👀. You can also talk to one role in a private chat. Roles hand work to each other with `@role:` lines, and a role moves to its next model by itself when one hits a limit or fails. The prompt each role is sent is in [chats-prompt.md](chats-prompt.md).

## Depends on

- [chats-prompt.md](chats-prompt.md): what a role is sent each turn.
- [clis-and-accounts.md](clis-and-accounts.md): running the CLIs (`Deps.run`, `RunSpec`, `RunResult`, limits).
- [team-memory.md](team-memory.md): context files, compaction, `Compactor`.
- [chats-questions.md](chats-questions.md): the `team_ask`/`team_done`/`team_outcome` tools and topics.
- [commands.md](commands.md): commands that queue role calls and read reply endings.
- Roles and defaults: `src/main/team/roles.ts` (`LEAD` is `design`, the first tier of a chat; `BUILDER` is `dev`, which a command asks; `mayCall`, `MAX_MODELS` = 4).
- Files under `~/.ai-desktop/` (or `AI_DESKTOP_HOME`), see Data.

## Where the code is

| Part | `path:symbol` |
|---|---|
| Owner's message, routing | `src/main/team/engine.ts:Engine.send` |
| Queue loop, side by side per role | `src/main/team/engine.ts:Engine.drain`, `Engine.ready`, `Engine.step` |
| One call, fallback models | `src/main/team/engine.ts:Engine.call` |
| Reply recorded, `@` chain queued | `src/main/team/engine.ts:Engine.finish` |
| Thread/look instructions | `src/main/team/engine.ts:Engine.where` |
| Folder lock | `src/main/team/engine.ts:createLock` |
| Models not available | `src/main/team/engine.ts:Availability` |
| What each viewer has open, private chat included | `src/main/team/viewer.ts:Viewer`, `src/main/team/app.ts:TeamApp.join`, `TeamApp.openSession`, `TeamApp.talk` |
| Reactions | `src/main/team/engine.ts:Engine.react`, `src/main/team/reactions.ts:passes` |
| Interrupt, stop, retry | `src/main/team/engine.ts:Engine.interrupt`, `Engine.stop`, `Engine.unblock`, `Engine.tryAgain` |
| Manual model change with handover | `src/main/team/engine.ts:Engine.changeModels` |
| `/discuss` | `src/main/team/engine.ts:Engine.discuss` |
| Who a message is for | `src/main/team/mentions.ts:ownerTargets`, `audience`, `visibleTo`, `agentRequests` |
| Turns outside the queue, team tool calls | `src/main/team/turns.ts:Turns` |
| Reply endings | `src/main/team/endings.ts:verdictOf`, `partsOf`, `needsOwner`, `numberOf`, `yesOrNo`, `isPending` |
| Chat view, threads, private view, bar | `src/renderer/team.ts:drawChat`, `drawBar`, `drawChannelHead`, `reactionRow`, `suggest` |
| Message rendering | `src/renderer/markdown.ts:renderMarkdown` |

## How it works

**Feature chat and project chat.** Both are an `Engine` with its own session folder. The project chat is the session id `project` (`src/main/team/store.ts:PROJECT_CHAT`) and sets `Deps.project.channel`. `TeamApp` sets `Deps.everyone = true`, so every role reads every open-chat message.

**Viewers.** The window, and later each browser page, is a `Viewer`: its open feature (`opened`), private chat (`direct`) and name. `TeamApp` keeps them; an `Engine` knows none, so nothing one viewer or a role does moves another viewer. The page sends each message with the chat it showed (`ChatPlace`); when that is not what the viewer has open now, the viewer goes there first (`TeamApp.send`). A deleted feature closes for every viewer.

**Routing your message** (`Engine.send`):
- `ownerTargets` reads only the `@role` words at the very start. Unknown names give a notice; a message naming only unknown roles runs nothing.
- Open chat, no thread: every role gets a call. Named roles answer; the rest get a `look` call. With nobody named, all roles look, and `dev` is told to answer unless it is clearly another role's task. The entry's `to` is the named roles, else `[dev]`.
- Reply in a thread (`thread` = index of a top-level message): the named roles; else the role whose last reply there said `Result: waiting for user`; else every role already in the thread; else `dev`. One target is named; several targets all only look.
- Private chat (the `dm` argument): goes to that role, marked `dm`. Naming one other role moves the writer's private chat to it (the return value). Naming several roles puts the message in the open chat.
- A message where a role waits for you (`job.question`) answers that call instead of starting a new one: in the thread or the private chat it asked in, by its name, or in the open chat when it asked outside both (a command's helper).
- A private message is never the answer a command waits for (`TeamApp.send`).
- Named roles are queued before lookers. Each call is a `Job` with `msg` (the owner message), `level` 1, `thread` or `dm`, and `about` (the entry its reaction goes on).

**Who runs next** (`Engine.ready`): the first queued job whose role is not busy, whose `msg` is not held by a blocked or questioning job, that a command allows (`Hooks.mayRun`), and, for a report or the lead's `/discuss` summary, with no earlier job of the same `msg` still queued. `Engine.drain` starts every ready job at once; each role runs one call at a time.

**Folder lock** (`createLock`): calls that name different shares (roles) run side by side in the project folder; the same role runs in turn. A command's call in the project folder (no `cwd`) has it to itself.

**One call** (`Engine.step`, `Engine.call`):
2. `needDocuments` asks for the role's documents folder (not for look calls).
3. The model is the first of the role's list not tried and not marked in `Availability`. `deps.ready` false: noted, next model.
4. The prompt is built (see [chats-prompt.md](chats-prompt.md)), the role's `{role}.yaml` progress record is written, and the CLI runs. `Engine.track` keeps files (last 100), commands (last 50) and the last message (4000 chars).
5. After a reply, `docProblems`/`templateProblems` may add a notice about documents.

**Model handoff at a limit** (inside `Engine.call`): a run with no reply that was not stopped sets `job.handoff`. A limit marks the model until its reset time (at least 60 s) or 15 min (`RETRY_AFTER_MS`); a failure marks it 15 min, except the only usable model, which is tried once more first. A switch marks it "you switched". The session is forgotten unless it was a limit. The next model starts a fresh session and gets "Unfinished work to continue": the saved record (only if it is for this request and not `done`) plus `gitState` (branch, worktrees, `git status`, `git diff HEAD`). With no model left the job blocks with `no-model` (Try again clears the marks). `Availability` is shared by all sessions and lives in memory only.

**Manual model change** (`Engine.changeModels`): refuses names matching `free`; probes the new model in a temp folder ("Reply with exactly one word: ready"). If the CLI or account changes and a session exists, the old model writes the role's context files (`savePrompt`), then the new model is seeded from them. See [team-memory.md](team-memory.md).

**The `@` chain** (`Engine.finish`, `agentRequests`):
- A role asks another by ending its final reply with paragraphs of `@role: request` lines (continuation lines join the request). Lines inside a code fence, or with prose after them, do not count. `Verdict:`/`Part:`/`Needs owner:`/`Issue:`/`PR:` lines may sit among or after them.
- `mayCall`: any role may ask any other role, not itself. The asked role joins the chat members.
- `MAX_LEVELS` = 3: a request from a level-3 reply is not run; a notice says so.
- Each asked role gets a level+1 job in the same thread/dm. Then a `report` job reruns the asker with `REPORT` ("The roles you asked have answered...") after they finish.
- Each ask and answer is logged to `{from}-to-{to}.yaml`, keyed by job id; a later answer replaces the earlier one.
- `/discuss` jobs run no requests.

**Questions to you.** A reply with a `Result: waiting for user` line: at level 2 or more the job is kept as `question` and holds its chain until you answer. No view moves. `SessionView.asking` names the role, with `askingThread` or `askingDm` for where; a level 1 question in a private chat is named too, until you write again. The bar shows where it was asked with a Reply button, unless you are looking at that chat.

**"Not related" and reactions.** A look call can call `team_react` (or write a `Team:` line). If the reply `passes` (only "not related"/"not relevant"/"not my task", or under 120 chars after an `eyes` reaction with no `@role:` or `Result:` line), the app puts 👀 from the role on the message, saves the session, restores the role's previous progress record, adds no chat entry and counts no run. A look call that only reacted with an empty reply counts as "not related". Otherwise the reply goes in the thread and any reaction is added. Allowed emoji: `EMOJI` (eyes, thumbsup, white_check_mark, heart, tada, thinking). You toggle your own with `Engine.react`.

**Interrupt and stop.** A message to a busy role queues; the bar shows Interrupt. `Engine.interrupt` moves it first and stops the run; the stopped job is dropped, its session forgotten, and the new job carries the record as `cut`. Stop kills running calls, else drops the waiting request. After an app restart, calls that were running block as `interrupted` with `handoff`, and look calls are dropped.

**Turns outside the queue** (`Turns`): topic messages to a main session (`Turns.main`), topic forks (`Turns.fork`, read-only), your typed `/compact` (`Turns.typed`), Refresh skill and compaction. `Turns.call` runs the team tools; `Turns.lines` runs `Team:` lines for `agy`. Details in [chats-questions.md](chats-questions.md) and [team-memory.md](team-memory.md).

**Renderer.** `drawChat` shows each top-level message with its thread under it, and live runs (from `onLive`) in place. In a private chat it shows `dm` entries, older direct entries, notices naming the role, and `ThreadLink`s to threads the role replied in (from `TeamApp.links`). Clicking a role runs the `talk` action; "Show all roles" leaves. `suggest` completes `/command` and leading `@role`. `renderMarkdown` builds DOM nodes, never `innerHTML`; links open in the browser via the main process; HTML blocks preview in a `sandbox=""` iframe; mermaid (up to 20,000 chars) is loaded from `vendor/mermaid.min.js` with `securityLevel: "strict"` and shown as an image, not while a reply is still streaming; `:name:` becomes an emoji.

## Rules in code

- Only `@role` words at the start of your message pick roles -> `src/main/team/mentions.ts:ownerTargets`
- A role sees open-chat entries, its own private chat, and what it wrote or is addressed by -> `src/main/team/mentions.ts:visibleTo`
- Agent requests only from the reply's end, outside code fences -> `src/main/team/mentions.ts:agentRequests`
- At most 3 levels, 5 asks per call and 50 runs per owner message -> `src/main/team/engine.ts:MAX_LEVELS`, `MAX_ROUNDS`, `MAX_RUNS`, `Engine.step`, `Engine.finish`
- A role may not ask itself or an unknown role -> `src/main/team/roles.ts:mayCall`
- One call per role at a time; roles share the folder -> `src/main/team/engine.ts:Engine.ready`, `createLock`
- Fallback order is the role's list; a model is skipped while marked -> `src/main/team/engine.ts:Engine.current`, `Engine.call`
- No free models on a manual change -> `src/main/team/engine.ts:Engine.changeModels`
- Saved queue, config and topics are checked field by field because agents can edit them -> `src/main/team/engine.ts:Engine.loadQueue`, `Engine.config`, `Engine.loadTopics`
- Reply endings are read outside code blocks; the last `Key:` line wins -> `src/main/team/endings.ts:last`
- A bystander's "not related" leaves no message and no run count -> `src/main/team/engine.ts:Engine.finish`, `src/main/team/reactions.ts:passes`
- Model text is never put in the page as HTML -> `src/renderer/markdown.ts:renderMarkdown`

**Reply endings** (`endings.ts`, read by `src/main/team/command-run.ts`, see [commands.md](commands.md)):
- `Verdict: accept|concerns`; without one, the last line may be `ready`, `approved`, `passed`, `not ready`, `failed`, etc. -> `verdictOf`
- `Part: Why|What|Acceptance criteria|Approach|Design|Security`; `PART_OWNER` maps each to `dev`, `qa`, `design` or `cybersecurity` -> `partsOf`
- `Needs owner: why`, or `Result: waiting for user|blocked|partly done`, `Verdict: blocked|disagree`, or a last line `blocked` -> `needsOwner`
- `Issue: #N`, `PR: #N` -> `numberOf`; a last line starting with `no` -> `yesOrNo`; a `Pending:` placeholder -> `isPending`
- `Result: waiting for user` is also read by `Engine.send` and `Engine.finish` (not via `endings.ts`).

## Data

Session folder: `~/.ai-desktop/{project}/{feature}/`, or `~/.ai-desktop/{project}/project-chat/` for the project chat.

| File | Shape |
|---|---|
| `conversation.yaml` | `ChatEntry[]`: `at`, `from` (`you`/`app`/role), `by` (which person, when the viewer has a name), `text`, `kind` (`message`/`notice`), `to`, `dm`, `channel`, `thread`, `reactions` {emoji: names}, `model`, `api`, `tokens` (`src/shared.d.ts:ChatEntry`) |
| `queue.yaml` | `next`, `jobs` (`Job`), `counts` {msg: runs}, `running` [job ids] |
| `config.yaml` | `roles` {role: ModelChoice[]}, `sessions` {slot: `key`, `id`, `seen`, `compacted`, `total`}, `members` [roles] |
| `{role}.yaml` | `Progress`: `request`, `from`, `model`, `status`, `files`, `commands`, `lastMessage`, `response` |
| `{from}-to-{to}.yaml` | list of `id`, `at`, `request`, `answer` |
| `lifecycle.jsonl` | one JSON line per event (`start`, `continue`, `report`, `failed`, `react`, `talk.start`, `model`, ...) |
| `sessions.yaml`, `topics.yaml`, `discussion/` | compaction activity and topics, see [team-memory.md](team-memory.md), [chats-questions.md](chats-questions.md) |
| `~/.ai-desktop/windows.yaml` | {model: context window} learned from runs |

A slot is the role name, or `"{role} {cwd}"` for OpenCode outside the project folder (`Engine.slot`).

## Tests

- `test/team-engine.test.ts`: queue, chain, limits, fallback, handoff, interrupt, prompt.
- `test/team-channels.test.ts`: feature/project chat, look and passes, threads, private chats, reactions.
- `test/team-viewers.test.ts`: two viewers at once, where a message lands, who wrote it.
- `test/team-parse.test.ts`: `mentions.ts` and `endings.ts`.
- `test/team-agy.test.ts`: `Team:` lines. `test/team-sessions.test.ts`: `Turns`. `test/team-roles.test.ts`: windows, refresh.
- The renderer has no unit tests; `pnpm smoke:team` or by hand.

## Known gaps

- `docs/plan.md` says a message with no `@` goes to `dev` and "One agent runs at a time per project folder"; code calls every role (look calls) and runs roles side by side.
- `docs/plan.md` says the conversation is "compressed at a size limit"; code drops the oldest messages beyond 60,000 chars.
- `docs/plan.md` lists `{role}.yaml` as "instruction, flow, request, response, decision, current step"; code writes `Progress`.
- `docs/plan.md` line "choose Try again or Change models. The app waits" contradicts the automatic fallback.
- By design (owner, 2026-12-23): with nobody named, if every role, `dev` included, replies "not related", only the 👀 reactions show.
- Private chats are sent only to their role, but they sit in the session's `conversation.yaml`, which any role running with full permissions can read. The owner accepts this (2026-12-23).
- Risk: in a thread with several roles and no `@`, all of them only look.
- Risk: roles side by side in one folder can overwrite each other's edits (README says so).
- Every open-chat message costs one run per role (README says so).
