---
title: Project architecture
summary: How the Electron app is split into main, preload and window, how they talk, where data lives, and what every source file does
owner: dev
feature: project
updated: 2026-12-23
verified: fbe2019
code: src/main/main.ts, src/main/team/ipc.ts, src/preload/preload.ts, src/shared.d.ts, src/main/team/app.ts, src/main/team/store.ts, src/main/team/engine.ts, src/renderer/index.html
---

# Project architecture

## Purpose

AI Desktop is a macOS Electron app. It shows the login state and usage of four AI CLIs (`claude`, `codex`, `opencode`, `agy`), opens them in a terminal, and runs a team of roles (`dev`, `qa`, `design`, `cybersecurity`, plus your own) that call those CLIs on a project folder. This page is the map; each feature has its own page.

## Depends on

- Feature pages: [chats.md](chats.md), [clis-and-accounts.md](clis-and-accounts.md), [team-memory.md](team-memory.md), [chats-questions.md](chats-questions.md), [commands.md](commands.md), [skill-index.md](skill-index.md), [documents.md](documents.md).
- Build, run and test: [infra/build-and-test.md](infra/build-and-test.md).
- External programs found on your `PATH`: the four CLIs, `git`, `gh` (`src/main/env.ts:searchPath`).
- The macOS Keychain through Electron `safeStorage`, for API keys.
- A dev-team skills folder; default `~/Documents/code/dev-team/skills` (`src/main/team/store.ts:Store.skillsFolder`).
- The environment variable `AI_DESKTOP_HOME` replaces `~/.ai-desktop` (used by the smoke scripts).

## Where the code is

| Part | `path:symbol` |
| --- | --- |
| App start, window, CLI/terminal requests | `src/main/main.ts:createWindow`, `src/main/main.ts:register` |
| Sender check for every request | `src/main/main.ts:allowed`, `src/main/main.ts:check`, `src/main/page.ts:isOwnPage` |
| Team request handlers | `src/main/team/ipc.ts:registerTeam` |
| Bridge into the window | `src/preload/preload.ts` (`window.desktop`, `window.team`) |
| Shared types (`DesktopApi`, `TeamApi`, `TeamView`, ...) | `src/shared.d.ts` |
| Engine wired to real CLIs, git, dialogs | `src/main/team/app.ts:TeamApp` |
| One session's role calls | `src/main/team/engine.ts:Engine` |
| App files on disk | `src/main/team/store.ts:Store` |

## How it works

### Three processes

- **Main** (`src/main/`, Node). Owns the window, all files, all child processes (CLIs, `git`, `gh`, the PTY terminal) and the network. Compiled by `tsconfig.json` as CommonJS.
- **Preload** (`src/preload/preload.ts`). Runs before the page with `contextIsolation`. Exposes two objects with `contextBridge.exposeInMainWorld`: `desktop` (`DesktopApi`: status, folder, terminal) and `team` (`TeamApi`: projects, sessions, chat, settings, skills). Each method is one `ipcRenderer.invoke` or `send`.
- **Renderer** (`src/renderer/`). Plain scripts with no imports and no Node, loaded in order by `index.html`: xterm, `renderer.js`, `commands.js`, `markdown.js`, `team.js`, `docs.js`, `settings.js`, `catalog.js`. Compiled by `tsconfig.renderer.json`. They share globals and the types in `src/shared.d.ts`.

### How a window starts

1. `app.whenReady` in `src/main/main.ts` sets a small menu (no Reload), denies every permission request, calls `register`, then `createWindow`.
2. `register` calls `registerTeam` (creates the `TeamApp` and the `team-*` handlers), then adds the CLI handlers (`status`, `open-site`, `folder`, `choose-folder`, `usage-key`, `terminal-*`).
3. `createWindow` opens one `BrowserWindow` (1360x840) with `sandbox`, `contextIsolation`, no `nodeIntegration`, no dev tools, and loads `dist/renderer/index.html`.
4. Links never navigate the window: `setWindowOpenHandler` and `will-navigate` hand `http`/`https` addresses to your browser (`src/main/page.ts:webAddress`).
5. Closing the window or a renderer crash stops the terminal. On `before-quit` the app stops usage reads, calls `TeamApp.shutdown`, and waits for open terminals to end.

### IPC surface

- Requests (`ipcMain.handle` / `ipcRenderer.invoke`): every one goes through `check`, which throws unless the sender is our window and its frame is our own `index.html`.
- One-way messages (`terminal-input`, `terminal-resize`, `terminal-stop`): checked with `allowed` and ignored quietly when refused.
- Main to window: `terminal-data`, `terminal-exit`, `team-changed` (something changed; the page calls `team.view()` again), `team-live` (replies in progress), `team-run-ended` (usage may have changed).
- Channel names: `desktop` uses `status`, `open-site`, `folder`, `choose-folder`, `usage-key`, `terminal-start`; `team` uses `team-<action>` (37, listed in `src/main/team/ipc.ts:registerTeam`).
- Arguments from the window are typed `unknown` in `TeamApp` and checked there.

### How `app.ts` wires the engine

`TeamApp` is the only place that touches the real Mac for the team:

- One `Engine` and one `CommandRunner` per session folder, made on first use (`TeamApp.engine`). It passes a `Deps` object: the `Store`, the session folder, the role file builder (skill + catalog skills + documents note + sub-agents), `ready` (CLI installed and signed in, or account usable), `run`, `gitState`, the shared `Availability` and lock, the `TeamBridge` socket and the MCP script `dist/main/team/mcp-server.js` run with Electron as Node.
- `TeamApp.run` finds the binary, builds a clean child environment (`src/main/env.ts:childEnv`), adds an account's API key only for an account run, and starts `src/main/team/runner.ts:runCli`. Every run goes through `src/main/team/meter.ts:Meter.track`.
- `gitState` asks `git` for branch, worktrees, status and diff (cut at 20,000 characters) for a model that takes over work.
- The catalog downloads from GitHub with `fetch`, no redirects, a 30 s timeout.
- `ipc.ts` gives it the window callbacks: `changed`, `notify` (macOS notification when the app is not in front), `live`, `ran`, folder dialogs, and `powerMonitor` `resume` -> `TeamApp.powerResumed`.

## Main flows

```mermaid
sequenceDiagram
  participant W as team.ts (window)
  participant P as preload
  participant A as TeamApp
  participant E as Engine
  participant C as CLI
  W->>P: team.send(text, thread)
  P->>A: invoke team-send
  A->>E: send(message, thread)
  E->>E: append to conversation.yaml, push jobs to queue.yaml, pump
  E->>A: deps.run(spec) via Meter.track
  A->>C: runCli (JSON event lines)
  C-->>W: team-live (text so far)
  C-->>E: result
  E->>E: finish: append reply, queue @role requests
  E-->>W: team-changed -> team.view() redraws chat
```

1. `TeamApp.send` trims the text to 20,000 characters and routes it: `/decide N text`, `/discuss`, `/compact` (sent to the CLI as typed), `/<name>` (a command, [commands.md](commands.md)), an answer to a waiting command, else `Engine.send`.
2. `Engine.send` picks the targets (named `@role`s, the thread's roles, the private chat's role, or every role), writes your message to `conversation.yaml` and one job per role to `queue.yaml`. See [chats.md](chats.md).
3. `Engine.step` / `Engine.call` check the model is ready, build the prompt (`src/main/team/prompt.ts:buildPrompt`), and call `deps.run`. See [clis-and-accounts.md](clis-and-accounts.md).
4. While it runs, `Meter` keeps the text so far; `team-live` sends it to the window.
5. `Engine.finish` writes the reply, then queues the `@role: request` lines at its end (`src/main/team/mentions.ts:agentRequests`). `changed()` sends `team-changed`; the window calls `team.view()` and redraws.

## Data

Everything is under `~/.ai-desktop/` (or `$AI_DESKTOP_HOME`). The folder is mode `0700`; YAML files are `0600` and written to a temporary name then renamed (`Store.write`). A YAML file that cannot be parsed throws instead of being replaced (`Store.read`).

```
~/.ai-desktop/
  settings.yaml            skillsFolder, models (default models per role)
  windows.yaml             context window size per model
  opencode-usage-key       OpenCode usage key, Keychain-encrypted
  accounts/                accounts.yaml (names only) and {id}.key (encrypted)
  roles/                   {role}.md, {role}.docs.md, {role}.agents.yaml, {role}.codex/*.toml
  skills/                  built role files {role}.md, compact.md, index.md, index/{group}.md
  commands/                your own command files
  plug-in/                 downloaded skills: catalog.json, applied.yaml, {source}/...
  {project-id}/
    project.yaml           name, directory, brief, docs (role -> folder inside the project)
    project-chat/          the project's own chat (session id "project")
    session-N/             one feature
      feature.yaml         name
      config.yaml          roles (models), sessions (CLI session ids), members
      conversation.yaml    the chat
      queue.yaml           queued and waiting calls
      {role}.yaml          a role's run in progress
      {from}-to-{to}.yaml  answers between roles
      topics.yaml, discussion/, sessions.yaml, usage.yaml
      command.yaml, tokens.yaml, worktrees/   a running command
      lifecycle.jsonl      audit lines
```

Project ids are slugs of the name; `skills`, `commands`, `accounts`, `roles`, `plug-in` are reserved (`Store.createProject`). The team socket is `$TMPDIR/aid-<random>.sock` (`src/main/team/bridge.ts:TeamBridge.listen`). A role's memory lives in the project itself, `{project}/.AI/{role}/` ([team-memory.md](team-memory.md)).

## Source files

| File | What it does |
| --- | --- |
| `src/main/main.ts` | App start, the one window, sender checks, CLI status and terminal requests |
| `src/main/page.ts` | Is a frame our own page; which links may open in the browser |
| `src/main/computer.ts` | Staying awake, and opening at sign-in ([web.md](web.md#this-computer)) |
| `src/main/clis.ts` | The four CLIs: status command, sign-in action, site |
| `src/main/env.ts` | `PATH` from a login shell, finding binaries, the child environment |
| `src/main/status.ts` | Runs a CLI's status command and reads login state |
| `src/main/usage.ts` | Subscription usage left, read from the CLIs |
| `src/main/opencode-usage.ts` | OpenCode Go usage with an encrypted key |
| `src/main/terminal.ts` | One PTY terminal running a CLI (`node-pty`) |
| `src/main/team/ipc.ts` | Creates `TeamApp` and the window's viewer, registers `team-*` handlers, notifications |
| `src/main/team/viewer.ts` | What one viewer (the window, later a browser page) has open, and its person's name |
| `src/main/team/app.ts` | Joins engines to real CLIs, git, dialogs, catalog, accounts |
| `src/main/team/engine.ts` | One session's queue, role calls, `@` chain, model handoff |
| `src/main/team/store.ts` | The YAML files under `~/.ai-desktop` |
| `src/main/team/adapters.ts` | Per-CLI run arguments and JSON event parsing |
| `src/main/team/runner.ts` | Starts and stops one CLI process group |
| `src/main/team/meter.ts` | Replies in progress and token counts (`usage.yaml`) |
| `src/main/team/prompt.ts` | What a role is sent |
| `src/main/team/mentions.ts` | Who a message is for; `@role:` requests in replies |
| `src/main/team/roles.ts` | Built-in and custom roles, who may ask whom, default models |
| `src/main/team/accounts.ts` | Named API-key accounts |
| `src/main/team/context.ts` | Role memory in `{project}/.AI/{role}/` |
| `src/main/team/compaction.ts` | When a role session is compacted |
| `src/main/team/idle.ts` | Idle timers by timestamp |
| `src/main/team/topics.ts` | Questions between roles as forked sessions |
| `src/main/team/turns.ts` | App-made turns and team tool actions |
| `src/main/team/bridge.ts` | Local socket the team tools call |
| `src/main/team/mcp-server.ts` | MCP server a CLI starts to reach the team tools |
| `src/main/team/look-back.ts` | Finds and reads earlier messages of a project ([look-back.md](look-back.md)) |
| `src/main/team/reactions.ts` | Emoji reactions |
| `src/main/team/commands.ts` | Command file schema, checks, defaults |
| `src/main/team/command-run.ts` | Runs a command's steps, reviews, questions |
| `src/main/team/consult.ts` | One answer from one named model |
| `src/main/team/discuss.ts` | Discussion members; local pentest targets |
| `src/main/team/endings.ts` | Reply ending lines a command reads |
| `src/main/team/github.ts` | `git` and `gh` for commands |
| `src/main/team/skills.ts` | Builds one file per role from the skills folder |
| `src/main/team/skill-index.ts` | Index of your other installed skills |
| `src/main/team/catalog.ts` | Official skill repositories: list, install, apply |
| `src/main/team/sub-agents.ts` | A role's helper agents |
| `src/main/team/docs.ts` | Project documents and role document folders |
| `src/main/web/switch.ts` | Web access on or off, `web.yaml` ([web.md](web.md)) |
| `src/main/web/server.ts` | The team over HTTP on this computer: checks, files, calls, changes |
| `src/main/web/calls.ts` | What a browser page may ask for |
| `src/main/web/access.ts` | Checks Cloudflare Access's token |
| `src/preload/preload.ts` | Exposes `desktop` and `team` to the page |
| `src/shared.d.ts` | Types shared by all three parts |
| `src/renderer/index.html` | The page, its CSP and script order |
| `src/renderer/style.css` | Styles |
| `src/renderer/renderer.ts` | CLIs view and terminal; shared helpers |
| `src/renderer/team.ts` | Team view: projects, sessions, chat, roles |
| `src/renderer/markdown.ts` | Safe markdown and mermaid rendering of messages |
| `src/renderer/commands.ts` | Commands screen |
| `src/renderer/docs.ts` | Documents page |
| `src/renderer/settings.ts` | Settings screen |
| `src/renderer/catalog.ts` | Skill index table |
| `src/renderer/web.ts` | In a browser only: the page's functions over HTTP |

## Tests

- `test/main.test.ts`: `isOwnPage`, `webAddress`.
- `test/team-app.test.ts`: `TeamApp` with fake runs; `test/team-files.test.ts`: `Store`.
- `pnpm smoke` and `pnpm smoke:team` check the window, the sender checks and the IPC end to end ([infra/build-and-test.md](infra/build-and-test.md)).

## Known gaps

- The README "Code" table leaves out many files (`catalog.ts`, `bridge.ts`, `mcp-server.ts`, `topics.ts`, `turns.ts`, `skill-index.ts`, `docs.ts`, `sub-agents.ts`, the settings, docs and catalog scripts).
- `ipc.ts` passes window arguments straight to `TeamApp`; the checks live in each method, not in one place.
- `~/.ai-desktop` on this machine also holds a `skill/` folder that no code in `src/` names. Unknown: what made it.
