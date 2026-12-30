---
title: Questions between roles
summary: The team tools a role's CLI calls, how they reach the app, and how a topic runs from question to outcome
owner: dev
feature: chats
updated: 2026-12-23
verified: fbe2019
code: src/main/team/mcp-server.ts, src/main/team/bridge.ts, src/main/team/topics.ts, src/main/team/turns.ts, src/main/team/engine.ts, src/main/team/adapters.ts, src/main/team/app.ts
---

# Questions between roles

Business rules: [../business/chats.md](../business/chats.md) (owner: design).

## Purpose

A role can ask another role of its feature a question it cannot settle itself. The app runs it as a topic: a read-only copy of the target's session answers, the app relays messages, and both main sessions get an outcome note. The tools also let a role react to a message with an emoji.

## Depends on

- [chats.md](chats.md): main turns, the chat notices and `/decide N text`.
- [clis-and-accounts.md](clis-and-accounts.md): how Claude and Codex are given the MCP server, read-only consultant flags, `agy`'s `Team:` lines.
- [team-memory.md](team-memory.md): an open fork pauses the idle timer and blocks compaction.
- A private Unix socket in the OS temp folder, and the app binary run as node (`ELECTRON_RUN_AS_NODE=1`) for `mcp-server.js`.

## Where the code is

| Part | `path:symbol` |
| --- | --- |
| Tool list for the CLI | `src/main/team/mcp-server.ts:TOOLS` |
| JSON-RPC over stdio | `src/main/team/mcp-server.ts:handle` |
| Call to the app | `src/main/team/mcp-server.ts:viaSocket` |
| Socket and tokens | `src/main/team/bridge.ts:TeamBridge` |
| Token per run | `src/main/team/turns.ts:Turns.tools` |
| Tool checks and effects | `src/main/team/turns.ts:Turns.call` |
| `agy` text form | `src/main/team/turns.ts:Turns.lines`, `src/main/team/prompt.ts:TEAM_LINES` |
| Topic lifecycle | `src/main/team/topics.ts:Topics` |
| Requester turn | `src/main/team/turns.ts:Turns.main`, `src/main/team/engine.ts:Engine.mainTurn` |
| Consultant turn | `src/main/team/turns.ts:Turns.fork` |
| Saving and discussion log | `src/main/team/engine.ts:Engine.saveTopics` |
| CLI config | `src/main/team/adapters.ts:claudeMcp`, `src/main/team/adapters.ts:codexMcp` |

## How it works

**Reaching the app.** `TeamApp` starts one `TeamBridge` at launch (`listen`): socket `{tmpdir}/aid-{12 hex}.sock`, mode `0600`. For each main or fork run, `Turns.tools` registers a random 32-hex token with a `CallContext` (`role`, `kind` `main` or `fork`, `topic`) and a handler. The CLI gets an MCP server entry (Claude `--mcp-config`, Codex `-c mcp_servers.team...`) that starts `mcp-server.js` with `TEAM_SOCKET` and `TEAM_TOKEN`. `mcp-server.ts` answers `initialize`, `ping`, `tools/list` and `tools/call`; each call opens a connection and sends one line `{token, tool, args}`. The bridge answers `{text}` or `{error}`; an unknown token gets "This run may not use the team tools." The token is released when the run ends. Compaction runs and team discussion runs get no tools. `agy` has no per-run MCP: it writes `Team: {...}` lines that go through the same `Turns.call`.

**Tools** (checked in `Turns.call`; an error is the tool's error text):

| Tool | Input | Who | Effect |
| --- | --- | --- | --- |
| `team_react` | `emoji` (one of `EMOJI`) | main | Records a reaction on the message; with `eyes` the role replies `not related`. |
| `team_ask` | `to`, `question`, `refs?` (max 10, `file#section`) | main | Queues the question in the turn state. The topic opens only when the turn ends (`Turns.open`). |
| `team_done` | `topic` | main, requester, in a turn that carries that topic | Marks the topic done for the relay. |
| `team_outcome` | `topic`, `status` (`decided`, `rejected`, `needs-user`), `decision`, `reason`, `changes?`, `follow_up?`, `assumptions?`, `overturns?` | fork of that topic | Stores the outcome note. |
| `team_search`, `team_read` | [look-back.md](look-back.md) | main, fork | Find and read earlier messages. |

`team_ask` is refused from a fork, to an unknown role or to itself, a second time in one turn, and while the requester has a topic it opened that is `open`, `closing` or `needs-user`. A question asked in a run that failed is dropped.

**Topic lifecycle.** `Topics.ask` creates the topic and chains `run` after earlier topics, so topics of one feature run one at a time.

```mermaid
sequenceDiagram
  participant R as Requester main session
  participant A as App (Topics)
  participant F as Fork of target (read-only)
  participant T as Target main session
  R->>A: team_ask(to, question, refs)
  Note over R: turn ends, topic N opens
  A->>F: "[requester] question" (fork of target's session)
  F-->>A: answer
  A->>R: "Topic N: [target] answer"
  alt more needed (up to 5 exchanges)
    R-->>A: reply
    A->>F: "[requester] reply"
  else done
    R->>A: team_done(N)
  end
  A->>F: "This topic is finished. Call team_outcome"
  F->>A: team_outcome(N, status, decision, ...)
  A->>T: "Topic N: [app] Outcome ... Record this decision"
  A->>R: "Topic N: [target] Outcome ..."
  A->>A: end fork, write discussion log
```

Steps:
1. **Fork.** `Turns.fork` runs the target with `readOnly: true`. On Claude with a main session it forks it (`--fork-session`); otherwise it starts a fresh session from role file and chat. The first message has a consultant header. The fork's session ID is kept per topic; `onForkOpen` pauses the target's idle timer.
2. **Relay.** Each fork reply counts one exchange and goes to the requester's main session as `Topic N: [target] reply`, with a hint to call `team_done`. The requester's reply goes back as `[requester] reply`.
3. **Escalate.** At 5 exchanges (`MAX_EXCHANGES`) the topic becomes `needs-user`, the fork ends, and you are alerted. `/decide N text` (`Topics.decide`) sends `[user] Decision on topic N` to both roles and marks it `decided`.
4. **Close.** After `team_done` the status is `closing`. The fork is told to call `team_outcome`, with the decisions of other topics with the same target merged since this one started. No call gives a `needs-user` note "No outcome note was written."
5. **Merge.** The target's main session gets the note first, then the requester's. Replies are shown in the chat (`report`). For each `overturns` topic, its requester is told. The fork ends; status becomes the outcome's; `needs-user` alerts you.
6. **Timeout.** `Topics.sweep` runs every 60 seconds and on wake: an `open` topic with no message for 55 minutes (`TOPIC_IDLE_MS`) becomes `timeout`, with an alert. A running turn is not stopped; the relay stops after it.
7. **Failure.** A turn error makes it `failed` with an alert. At start, topics left `open` or `closing` become `failed` ("The app quit while it was running").

Every log line and status change calls `Engine.saveTopics`: it writes `topics.yaml` and the discussion log, makes the target join the chat, and posts a notice when the topic starts and when it is decided or rejected.

## Rules in code

- Only a run with a live token may call the tools -> `bridge.ts:TeamBridge.answer`.
- Socket is private to the user -> `bridge.ts:TeamBridge.listen` (`chmod 0600`).
- A request line over 1,000,000 characters drops the connection -> `bridge.ts:LINE_MAX`.
- A fork may not ask; only a fork writes the outcome, for its own topic -> `turns.ts:Turns.call`.
- One open topic per requester, one ask per turn -> `turns.ts:Turns.call`.
- A role may not ask itself or an unknown role -> `topics.ts:Topics.mayAsk`.
- `team_done` only by the requester, in a turn of that topic -> `turns.ts:Turns.call`.
- The consultant is read-only by CLI flags, not by prompt -> `turns.ts:Turns.forkLocked` (`readOnly`), `adapters.ts`.
- 5 exchanges then you decide -> `topics.ts:MAX_EXCHANGES`, `topics.ts:Topics.escalate`.
- 55 minutes without a message closes a topic -> `topics.ts:Topics.sweep`.
- Topics of one feature run one at a time -> `topics.ts:Topics.ask` (`chain`).
- The target records the decision before the requester hears it -> `topics.ts:Topics.merge`.

## Data

- `~/.ai-desktop/{project}/{feature}/topics.yaml`: list of `Topic`: `id`, `from`, `to`, `question`, `refs`, `status` (`open`, `closing`, `decided`, `rejected`, `needs-user`, `timeout`, `failed`), `exchanges`, `startedAt`, `lastAt`, `log` [`from`, `text`, `at`], `outcome?` (`status`, `decision`, `reason`, `changes`, `follow_up`, `assumptions`, `overturns`), `why?`. Checked on load (`Engine.loadTopics`).
- `~/.ai-desktop/{project}/{feature}/discussion/{id}-{from}.md` (mode `0600`, folder `0700`): heading, status, exchanges, refs, each log line, the outcome, the failure. Rewritten on each save.
- `{tmpdir}/aid-*.sock`: removed on quit (`TeamBridge.close`).

## Tests

- `test/team-bridge.test.ts`: MCP handling, socket, tokens.
- `test/team-topics.test.ts`: lifecycle, limits, escalate, decide, sweep, overturns, restart.
- `test/team-sessions.test.ts`: tool checks, main and fork turns, saving.
- `test/team-agy.test.ts`: `Team:` lines.
- `test/team-parse.test.ts`: `claudeMcp`, `codexMcp`.

## Known gaps

- sessions.md 2 lists three tools; `team_react` exists too.
- OpenCode roles get no team tools: no MCP entry and no `Team:` lines (`adapters.ts`, `Turns.once`). Yet README.md offers OpenCode as a role's agent, and the role prompt (`skills.ts`) tells every role to use `team_ask`.
- sessions.md 2 says the fork gets the question tagged `[requester-role]` or `[user]`; only `[requester]` is used for asks, and `[user]` only for `/decide`.
- sessions.md 2 says asks may come only from the role's own team, "the same as the `@` rules"; `Topics.mayAsk` only checks that `to` is a role and not the asker.
- sessions.md outcome note has `from:`/`to:` fields; `noteText` writes "Outcome of topic N between A and B: status", without `overturns`.
- A `needs-user` topic blocks its requester's next `team_ask` until you `/decide` it.
- For an overturned topic only its requester is told; the earlier topic's note is not changed (also listed as not built in sessions.md 7).
- By design (owner, 2026-12-23): the run token is in the CLI's arguments (MCP config), readable by other programs of the same user on this Mac, which already run with full permissions.
- Deleting a fork forgets it in the app; the CLI's transcript stays.
- Asks run one at a time per feature, not per Issue as sessions.md 2 says.
- The topic idle limit does not stop a turn already running.
