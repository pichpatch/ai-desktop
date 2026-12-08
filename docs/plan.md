# Plan: AI Desktop (macOS)

Status: **approved 2026-12-08.** Step 0 done. Step 1 prototype built but **open** until signing in from the app has been tried. Findings and sources: [research.md](research.md). Screens: [clickable mockup](https://claude.ai/artifact/7TC1DKPmGr36tiPqfwmwd9) (older than this plan; where they differ, the plan wins).

## 1. Goal

Keep working when one AI hits its limit: another AI picks up the same task from files, without needing the first one to write a handoff. Second goal: one clear UI for a team of roles.

**Worth building?** A window that only signs in and chats is not. [openbot](https://openbot.run/) already has agent teams, handoff and limit failover. This app is worth it for your dev-team roles and skills, a model per role, one usage header, and decision-level compression.

## 2. Scope of version 1

**Accounts**

- Four CLIs: `claude`, `codex`, `opencode`, `agy`. The app never reads, copies or stores a subscription token.
- One global subscription login per CLI, plus any number of named API-key accounts. All logged-in accounts appear in the model pickers. `agy` offers only the Gemini models your plan has.
- Not installed: a button to the official site, then sign in, check, ready. Login is checked at app start, before a run and after a failed run.

**Screens**

- Header: one icon per AI. Hover shows remaining usage and API accounts. `unknown` where it cannot be read (OpenCode, and Claude until its first run). Refreshed when a task finishes or a limit hits.
- Left panel (show/hide): projects and sessions. A project has a name, a local directory (required, fixed) and an editable brief. git is not required; the app recommends a GitHub repository so changes can be tracked.
- Right panel (show/hide): roles, with dots (green free, red working, gray needs fixing). Add from a searchable fixed list. Edit AI, then model, then effort, then Confirm. A role on an API account shows `[api]`. `pm` cannot be removed.
- Center: main chat, a working log per role, and agent-to-agent logs. Chat and logs can be compressed or deleted.
- Limit popup: project, role and task; wait or switch model (any AI). Idle roles are ignored. With no reset time, "wait" means a Retry button. Picking an API account needs no second confirmation.
- Deleting a project or session moves its app data to the Trash. Your directory is not touched.

**Default models** (editable in settings; a new session gets all 17 roles)

| Default | Roles |
| --- | --- |
| OpenCode `opencode-go/deepseek-v4.1-flash` | `pm` |
| Claude Opus | `po`, `tech-lead`, `design-lead`, `qa-lead`, `cyber-security` |
| Claude Fable | `code-reviewer`, `issue-reviewer`, `pentest` |
| Claude Sonnet | `dev`, `qa`, `design`, `devops` |
| Claude Haiku | `design-tester`, `junior-developer`, `junior-qa`, `junior-designer` |

Free models are not blocked.

## 3. App framework: Electron

TypeScript only, with `node-pty` and `xterm.js` for the terminal pane. Tauri is smaller but needs Rust, which is not installed. The main process runs CLIs and writes files. The window only displays: context isolation and sandbox on, no Node access, no remote content, checked messages between the two, and agent output shown as text.

## 4. Each CLI

Flags come from `--help` and docs. **No agent run has been tested yet.**

| CLI | Agent run (all permissions) | Login check | Sign in | Usage and limit |
| --- | --- | --- | --- | --- |
| claude | `-p --output-format stream-json --verbose --model --effort --add-dir --dangerously-skip-permissions` | `claude auth status` | `claude auth login` | Usage and reset time from the stream's `rate_limit_event`. Limit from the same event or the `rate_limit` error. |
| codex | `exec --json -C -m --add-dir --dangerously-bypass-approvals-and-sandbox` | `codex login status` | `codex login` | App server `account/rateLimits/read` |
| opencode | `run --format json --dir -m --variant --auto` | `opencode auth list` | `opencode auth login` | Usage `unknown`. Limit from errors. |
| agy | `-p --output-format stream-json --model --effort --add-dir --dangerously-skip-permissions` | Probably `agy usage --json`, else `unknown` | Interactive `agy` (unconfirmed) | `agy usage --json` |

- **Finding the CLIs:** resolve each binary through an interactive login shell, then known folders. A plain login shell misses `claude` and `opencode` on this Mac. Only `PATH` is taken from the shell: config-folder or proxy variables set in shell files are not seen.
- **Sign in:** in a terminal pane inside the app, so you can paste a code back. This pane is never recorded.
- **Account per run:** subscription runs have API-key variables removed. API-key runs get the key from the macOS Keychain as an environment variable. Commands the agent runs can see it. Keys are never logged. How `codex` and `opencode` accept a key this way is untested.

## 5. How work flows

**Files**, in `~/.ai-desktop/` (readable by you only). Folder names are made safe and unique.

```text
settings.yaml            default models, skills folder
skills/{role}.md         one complete file per role, no links
{project}/project.yaml   name, directory, brief
{project}/{session}/
  config.yaml            roles, AI, model, effort, members
  conversation.yaml      main chat (written by the app)
  {role}.yaml            instruction, flow, request, response, decision, current step
  {role}-to-{role}.yaml  every @ and its answer (written by the app)
```

Agents can open all of these files.

**One call to a role**

- Each role keeps its own saved CLI session. A call resumes it and sends only what is new since that role's last call. The process ends after the answer.
- A role's first call, and any call after a change of AI or model, a compression or deletion of the chat, or a lost session, starts a new session from the files: role file, project brief, conversation (compressed at a size limit), that role's own file, the new message.
- `config.yaml` records each role's session id.
- Measured reuse on one resumed call (research.md section 9): Codex 99%, `agy` 82%, Claude 51%, OpenCode 39%. The app records these numbers per call, and step 2 looks into why Claude's is low.

**Who talks to whom**

- A message with no `@` goes to `pm` only. You can `@` any role.
- An agent asks another by ending its reply with `@role: request`. The app reads this only from the agent's final reply, never from files or command output, shows it in the chat, runs that role and logs both sides.
- `pm` may `@` any role. `dev`, `qa` and `design` may `@` their junior. Others report back. At most 3 levels deep and 10 runs per message of yours, then the app asks you.
- Main chat members: `pm`, plus `po`, `tech-lead`, `design-lead`, `qa-lead`, `devops`, `cyber-security` when you or `pm` bring them in. Any other role answers once and does not join.
- Team discussion (on demand): each member gives one view, then `pm` summarizes and asks you to decide.
- A message to a busy role queues, with an Interrupt button.

**Handoff after a limit**

- The app records progress while the run is going: files touched, commands, last message, worktree and branch. Nothing depends on the cut-off agent writing a last note.
- The new AI gets that record, the role file, the conversation, and in a git folder `git status` (including new files) and `git diff`.

**Permissions and parallel work**

- Agents can do everything. The skills are the control: agents may push a branch and open a PR, never push to the default branch, merge or deploy.
- Several agents can change files at once, each in its own git worktree, as the skills direct.
- A folder without git has no worktrees, so the app runs one agent at a time there.

**Skills**

- Built from your dev-team folder (configurable) into one file per role, plus a short app section: how to `@` and how to report.
- `issue-reviewer` uses `my-review-issue`, `code-reviewer` uses `my-review-pr`, `pentest` uses `my-pentest`.
- Until the rewrite there is finished, build from the current files.

## 6. Build order

| Step | What | Done when |
| --- | --- | --- |
| 0. Spikes | Tiny real runs per CLI. Uses some quota; I ask before each. | research.md records, per CLI: event format, login check, session-folder access, full-permission run, cache reuse on a second call, and the limit error (captured when one happens; until then, from docs) |
| 1. Prototype | One window and one terminal pane | Four CLIs show logged in, logged out, not installed or `unknown`; one CLI can be signed in and used in the pane; started from Finder it still finds them |
| 2. Core test | `pm` (OpenCode) and `dev` (Claude), one project and session, files, `@` routing | `pm` assigns a fixed small task; a fake limit stops `dev` halfway; you switch `dev` to Codex; it finishes and the tests pass without you explaining again |
| 3. Team | All roles, members, discussion, queue, logs, compression, juniors, skills; each CLI status appears as it arrives | Each line under "Screens" (except usage and popup) and "Who talks to whom" passes a check |
| 4. Rest | `agy`, usage header, limit popup, API accounts, settings | All of section 2 passes |

If step 2 fails, stop and rethink.

**Edge cases, tested from step 2 on**

| Case | Behavior |
| --- | --- |
| App quits or crashes mid-run | Child processes are stopped; on restart the role shows interrupted, with Retry; queued messages are kept |
| Crash while writing a file | Write to a temporary file, then rename |
| Interrupt | Run stops, file changes stay, progress is recorded |
| Delete a project or session with running agents | Confirm, stop them, move to Trash |
| Limit during a run | Role turns gray; others keep working |

**Needed:** Node 22 and pnpm. Added after a trust check, at exact versions: `electron`, `node-pty`, `@xterm/xterm`, `@xterm/addon-fit`, `typescript`, `vitest`. `node-pty` ships ready-built binaries, so `@electron/rebuild` is not needed. Step 2 needs a YAML library; I ask then.

## 7. Risks

| Risk | What we do |
| --- | --- |
| Full permissions: nothing in the app stops a destructive command or a push to the default branch | Your choice; skills control it. GitHub branch protection would enforce the push rule. |
| A CLI does not report limits in a stable way | Match the error, and let you press "Switch" |
| Resumed calls still reuse little of the cache (Claude, OpenCode) | Record per call; look into it in step 2 |
| A small `pm` model writes `@` requests wrongly | Checked in step 2; change `pm`'s model if so |
| Skills written for Claude Code behave differently in other CLIs | Checked in step 2 |
| CLI updates change flags or output | One adapter per CLI, version check, tests against recorded output |
| Logs hold whatever agents print, including secrets | Folder readable by you only; sign-in pane not recorded |
| Provider terms | research.md section 1. Your call for personal use. |

## 8. Out of scope

Windows and Linux, mobile, cloud sync, multiple users; reading or reusing login tokens; acting as a model proxy; several subscription accounts for one CLI; automatic model switching; App Store, signing, auto-update; a built-in code editor.
