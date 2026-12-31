---
title: Agents and CLIs
summary: How the app finds, signs in to, runs and reads the four agent CLIs, moves a role between its agents, and shows usage
owner: dev
feature: clis-and-accounts
updated: 2026-12-26
verified: fbe2019
code: src/main/team/adapters.ts, src/main/team/runner.ts, src/main/team/accounts.ts, src/main/team/meter.ts, src/main/team/engine.ts, src/main/team/roles.ts, src/main/team/app.ts, src/main/clis.ts, src/main/env.ts, src/main/status.ts, src/main/usage.ts, src/main/opencode-usage.ts, src/main/terminal.ts, src/main/page.ts, src/main/main.ts, src/renderer/renderer.ts
---

# Agents and CLIs

Business rules: [../business/clis-and-accounts.md](../business/clis-and-accounts.md) (owner: design).

## Purpose

The app drives the official `claude`, `codex`, `opencode` and `agy` CLIs. Each role call starts one CLI process with full permissions and reads its JSON output. A role has a primary agent and up to three fallbacks. The CLIs view shows each CLI's sign-in state and usage, and opens a CLI in a terminal pane to use it or sign in.

## Depends on

- [chats.md](chats.md): the queue and threads that ask for role calls.
- [team-memory.md](team-memory.md): sessions, compaction and `.AI/{role}` memory that runs resume or rebuild.
- [skill-index.md](skill-index.md): role files and sub-agents passed to a run.
- External CLIs on `PATH`: `claude`, `codex`, `opencode`, `agy`. Their own logins; the app never reads their credential files.
- macOS Keychain through Electron `safeStorage` (API-key accounts, OpenCode usage key).
- `https://opencode.ai/inference/go/v1/usage` (OpenCode Go usage only).
- `~/.ai-desktop/` (or `AI_DESKTOP_HOME`): `accounts/`, `opencode-usage-key`, session `usage.yaml`.

## Where the code is

| Part | `path:symbol` |
| --- | --- |
| Run arguments per CLI | `src/main/team/adapters.ts:commandFor` |
| Team MCP tools for a run | `src/main/team/adapters.ts:claudeMcp`, `src/main/team/adapters.ts:codexMcp` |
| Output event parsing | `src/main/team/adapters.ts:readEvent` (`claudeEvent`, `codexEvent`, `opencodeEvent`, `agyEvent`) |
| Limit words | `src/main/team/adapters.ts:LIMIT` |
| Pay-per-use label | `src/main/team/adapters.ts:isPayAsYouGo` |
| Child process, stop, quit | `src/main/team/runner.ts:runCli`, `src/main/team/runner.ts:stopAllRuns` |
| Ready check and run start | `src/main/team/app.ts:TeamApp.ready`, `src/main/team/app.ts:TeamApp.run` |
| Primary and fallbacks | `src/main/team/engine.ts:Engine.call`, `src/main/team/engine.ts:Engine.current`, `src/main/team/roles.ts:MAX_MODELS`, `src/main/team/roles.ts:validChoice` |
| Not-available marks | `src/main/team/engine.ts:Availability` |
| API-key accounts | `src/main/team/accounts.ts:Accounts` |
| Replies in progress, tokens | `src/main/team/meter.ts:Meter` |
| CLI list, status parsing | `src/main/clis.ts:CLIS`, `parseClaude`, `parseCodex`, `parseOpencode`, `parseAgy` |
| PATH and child env | `src/main/env.ts:searchPath`, `src/main/env.ts:findBinary`, `src/main/env.ts:childEnv` |
| Status of all CLIs | `src/main/status.ts:allStatuses`, `src/main/status.ts:ask` |
| Claude and Codex usage | `src/main/usage.ts:claudeUsage`, `src/main/usage.ts:codexUsage` |
| OpenCode Go usage | `src/main/opencode-usage.ts:OpencodeUsage` |
| Terminal pane | `src/main/terminal.ts:startTerminal`, `src/main/terminal.ts:spawnTerminal` |
| Own page and web links | `src/main/page.ts:isOwnPage`, `src/main/page.ts:webAddress` |
| CLIs view and usage header | `src/renderer/renderer.ts:check`, `render`, `drawHeader`, `open`, `keyForm` |

## How it works

### Per-CLI facts

| | claude | codex | opencode | agy |
| --- | --- | --- | --- | --- |
| Binary | `claude` | `codex` | `opencode` | `agy` |
| How found | `findBinary` on `searchPath()` | same | same | same |
| Run args | `-p --output-format stream-json --verbose --include-partial-messages --model M [--effort E] [--disable-slash-commands] --strict-mcp-config [--mcp-config=…] [--agents …] --add-dir … --dangerously-skip-permissions`; prompt on stdin | `exec --json -m M --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check [-c model_reasoning_effort=…] [-c mcp_servers.team.…] -C cwd --add-dir … -`; prompt on stdin | `run --format json --dir cwd -m M --auto [--variant E] PROMPT`; extra config in `OPENCODE_CONFIG_CONTENT` | `-p PROMPT --output-format stream-json --model M --disable-slash-commands --add-dir … [--effort E] --dangerously-skip-permissions` |
| Consultant (read-only) | `--disallowedTools=Edit,Write,MultiEdit,NotebookEdit,Bash,Task,Agent` | `-s read-only` instead of bypass | a fresh agent `ai-desktop-consultant-<uuid>` denying all but read/glob/list, no `.env`, no grep | `--sandbox --settings` with deny rules for write, command, unsandboxed, mcp, execute_url |
| Resume | `--resume ID`; fork adds `--fork-session` | `exec resume … ID -` (no `-C`, no `--add-dir`) | `--session ID` | `--conversation ID` |
| Session id from | `system` event `session_id` | `thread.started` `thread_id` | any event `sessionID` | `init` `conversation_id` |
| Streaming text | Yes: `stream_event` text deltas become `live` | No: whole `agent_message` items | No: `text` parts per step | Yes: `step_update` `text_delta` pieces |
| End of turn | `result` event, `subtype: success` | `turn.completed` | process exit code 0 with no failure or limit | `result` with `status: SUCCESS` |
| Tokens | `result.usage`, per run | `turn.completed.usage`, whole session (`total`) | `step_finish` tokens, summed per run | `result.usage`, whole conversation (`total`) |
| Team tools | MCP server via `--mcp-config` | MCP via `-c` overrides, auto-approved | not given | written as `Team:` lines in the reply |
| Sub-agents | `--agents` JSON | `-c agents.<name>.config_file` | `OPENCODE_CONFIG_CONTENT` subagents | none |
| Sign-in check | `claude auth status` | `codex login status` | `opencode auth list` (version 2: `--standalone --format json`) | `agy usage --json` |
| Sign in | `claude auth login` | `codex login` | `opencode auth login` | plain `agy` (no login subcommand) |
| Usage source | `claude -p /usage --safe-mode --model haiku …` | `codex app-server`, `account/rateLimits/read` | OpenCode Go usage address with your key | `agy usage --json` buckets |
| Account key variable | `ANTHROPIC_API_KEY` | `CODEX_API_KEY` | per provider: `OPENCODE_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` | `GEMINI_API_KEY` |

A consultant starts no sub-agents. A sub-agent keeps the role's model unless its own model is of the same CLI.

### Finding a CLI and its environment

`searchPath` runs your shell as `$SHELL -lic` and prints only `PATH` between two marks, with a 10 second limit. It merges that with `process.env.PATH` and `knownDirs()`. The answer is cached; it is asked again when a CLI is missing. `childEnv` copies the app's environment without `*_API_KEY`, `*_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`, `CLAUDECODE` and `CLAUDE_CODE_*`, and sets `PATH`, `TERM` and `LANG`.

### A role run

1. `Engine.call` picks the first agent of the role that is not tried and not marked.
2. `TeamApp.ready` checks it: not installed, or signed out (from `ask`), means not ready. An account model checks only the account (`Accounts.problem`), not the sign-in.
3. `TeamApp.run` starts the CLI through `Meter.track` and `runCli`. An account run gets its one key variable from `Accounts.open`.
4. `runCli` spawns the binary detached (its own process group) in `spec.cwd`. It splits stdout into lines and parses each as JSON. A line over 20,000,000 characters is dropped. stderr keeps its last 4000 characters, only to spot a limit.
5. Each line becomes `Update`s through `readEvent`. Text deltas build the `live` reply; `text` with `replace` keeps only what was said after the last tool.
6. On close (or 2 seconds after exit, since a leftover program can hold the pipes), `finish` resolves: a reply; a compaction; a limit (from events or `LIMIT` on stderr); or an error such as `ended with code N without a reply`.

There is no time limit on a role run. Stopping sends `SIGTERM` to the group, then `SIGKILL` after 2 seconds. `StopWhy` is `stop`, `switch`, `quit` or `interrupt`. On quit `stopAllRuns` sends `SIGKILL` to every group.

A key given to a run is replaced by `[key]` in every JSON string and in text still arriving, before anything else sees it.

### Primary agent and fallbacks

A role has 1 to 4 agents (`MAX_MODELS`). `validChoice` accepts only `claude`, `codex`, `agy`, and `opencode` with `opencode-go/`, `anthropic/` or `openai/` models. An agy name that ends in an effort, as `agy models` lists them, is saved as the model and that effort: agy refuses such a name with another `--effort`.

```mermaid
flowchart TD
  A[next usable agent] -->|none| W[no-model: waits for you]
  A --> R{ready?}
  R -->|not installed / signed out / bad account| T[tried, next]
  R -->|yes| X[run]
  X -->|reply| D[done]
  X -->|stopped| S[stop]
  X -->|limit| L[mark until reset, min 1 min, else 15 min] --> T
  X -->|switch| M[mark 15 min: you switched] --> T
  X -->|error| F{only agent left and first failure?}
  F -->|yes| X
  F -->|no| G[mark 15 min: failed / failed twice] --> T
```

"Not available" means a mark in `Availability` that has not expired, or a failed ready check. Marks are shared by all sessions and lost when the app quits. After a failure the session is dropped (except on a limit) and the next agent starts fresh with a handoff from the files. `Engine.current` is the first unmarked agent, or the primary when all are marked.

### Meter

`Meter.track` wraps every run of a session. It keeps a `LiveRun` (role, model label, text, start time, thread or DM) while the run lasts. Text pushes to the window at most every 100 ms; only the last 40,000 characters are kept. On end it adds the run's tokens to the role in the session's `usage.yaml`. For CLIs that report whole-session totals (Codex, agy) it stores the total per CLI session and counts only the growth; a resumed session with no earlier total adds nothing. The window shows `R:` (read, cache included) and `W:` (written) per reply and per role.

### CLIs view

`allStatuses` runs each found CLI's status command (`ask`: home folder, 30 seconds, stdin closed, output never logged). It then reads usage: Claude by `/usage` (stops for the app run if an answer shows a turn or a cost), Codex by its app server, agy from the status answer, OpenCode from the saved key. `left` is the lowest `leftPercent`. The window draws rows with **Get it**, **Open**, **Sign in**, **Add usage key** and **Forget key**, and a header with the 5 hour and weekly left per AI.

The OpenCode key is checked (10–500 printable characters), encrypted with `safeStorage`, and written to `~/.ai-desktop/opencode-usage-key` (mode 600). `read` sends one `GET` with `Authorization: Bearer`, `redirect: "error"`, 15 seconds. 401, 403 and other answers become notes.

The terminal pane runs one CLI at a time through `node-pty` in the chosen folder. Opening another stops the first (`SIGHUP`, then `SIGKILL` after 2 seconds). Output goes only to the window.

## Rules in code

- Runs use all permissions; a consultant only reads -> `src/main/team/adapters.ts:commandFor`
- A model name may not start with `-`; only four model sources -> `src/main/team/roles.ts:validChoice`
- At most one primary and three fallbacks -> `src/main/team/roles.ts:modelList`, `src/main/team/engine.ts:Engine.setModels`
- Only the last usable agent gets a second try -> `src/main/team/engine.ts:Engine.call`
- A limit holds until its reset (at least 1 minute), else 15 minutes -> `src/main/team/engine.ts:Engine.call`
- Subscription runs get no API key variables -> `src/main/env.ts:childEnv`
- An account run gets exactly one key variable -> `src/main/team/app.ts:TeamApp.run`, `src/main/team/accounts.ts:Accounts.open`
- A key is saved only if the Mac can encrypt it -> `src/main/team/accounts.ts:Accounts.add`, `src/main/opencode-usage.ts:OpencodeUsage.save`
- A repeated key is shown as `[key]` -> `src/main/team/runner.ts:runCli`
- Stopping kills the whole process group -> `src/main/team/runner.ts:runCli`, `src/main/terminal.ts:end`
- Claude usage reading stops if it ever costs -> `src/main/usage.ts:claudeUsage`
- Only the app's own page may call the main process -> `src/main/page.ts:isOwnPage`
- Only http/https links without user or password open in the browser -> `src/main/page.ts:webAddress`
- Status keeps only auth method and plan, never the email -> `src/main/clis.ts:parseClaude`

## Data

- `~/.ai-desktop/accounts/accounts.yaml`: list of `{ id: acc-xxxxxxxx, name, cli, provider? }`. Folder mode 700.
- `~/.ai-desktop/accounts/<id>.key`: `safeStorage`-encrypted key, mode 600.
- `~/.ai-desktop/opencode-usage-key`: `safeStorage`-encrypted OpenCode Go key, mode 600.
- `<session dir>/usage.yaml`: `roles: { <role>: { read, write } }`, `totals: { <cli session id>: { read, write } }`. Non-numbers are dropped.
- Not written: terminal output, status output, stderr of runs.

## Tests

- `test/team-parse.test.ts`: `commandFor`, MCP config, `readEvent` for claude, codex, opencode, `isPayAsYouGo`.
- `test/team-agy.test.ts`: agy args, stream, `parseAgyModels`.
- `test/team-files.test.ts`: `runCli`, `stopAllRuns`.
- `test/team-meter.test.ts`: `Meter`.
- `test/team-accounts.test.ts`, `test/team-app.test.ts`: accounts and `TeamApp.ready`/`run`.
- `test/team-engine.test.ts`, `test/team-command-run.test.ts`: fallbacks and `Availability`.
- `test/team-sub-agents.test.ts`: sub-agent arguments.
- `test/main.test.ts`, `test/status.test.ts`, `test/usage.test.ts`, `test/opencode-usage.test.ts`, `test/terminal.test.ts`: CLIs view side.
- `src/renderer/renderer.ts` has no unit tests (smoke or by hand).

## Known gaps

- OpenCode 1 and 2 take other options; `src/main/status.ts:isOpencode2` asks `opencode --version` once per installed file. Version 2 runs with `--standalone` (its shared background server would not get this run's rules or key, and would work on after a Stop), takes the effort as `model#effort`, and trusts `PWD` over the folder it is started in, so every run and terminal is given its own `PWD`. Tried with 2.0.20 and 1.18.34 against a stand-in model.
- OpenCode 2.0.20 does not report the tokens of the last step of a turn that used a tool, so its counts are low.
- `docs/plan.md` says Claude usage comes from the stream's `rate_limit_event`; the code reads it from `claude -p /usage`. The event is used only to spot a limit.
- `docs/plan.md`'s args table omits `--include-partial-messages`, `--resume`/`--fork-session`, `--agents` and the read-only flags.
- agy's own `Shared Server` setting is off by default. Whether a run would use that server when you turn it on, and so go on after a Stop, is not tested.
- No limit message has been seen from any CLI, so `LIMIT` and limit events are best effort.
- No account has been tried with a real key; the variable names come from documentation.
- A role run has no time limit; a hung CLI runs until stopped.
- `[key]` hiding misses a reworded or split key; commands the agent runs can read the key.
- OpenCode runs get no team tools; OpenCode ends a turn only by exit code.
- `agy` cannot be given per-run MCP settings, so your own agy MCP servers apply.
- Unknown: whether `agy` reads Google variables left in the environment (`childEnv` does not remove them).
