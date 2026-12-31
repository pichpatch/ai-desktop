# Plan: AI Desktop (macOS)

Status: **approved 2026-12-08; cut to four roles on 2026-12-22** (`dev`, `design`, `qa`, `cybersecurity`, as in the dev-team skills; `dev` took over what `pm` did for the app). Role sessions, asking between roles and compaction were redone in [sessions.md](sessions.md), which says what of it is built; where they differ, sessions.md wins. Step 0 done. Step 1 prototype built but **open** until signing in from the app has been tried. Findings and sources: [research.md](research.md). Screens: [clickable mockup](https://claude.ai/artifact/7TC1DKPmGr36tiPqfwmwd9) (older than this plan; where they differ, the plan wins).

## 1. Goal

Keep working when one AI hits its limit: another AI picks up the same task from files, without needing the first one to write a handoff. Second goal: one clear UI for a team of roles.

**Worth building?** A window that only signs in and chats is not. [openbot](https://openbot.run/) already has agent teams, handoff and limit failover. This app is worth it for your dev-team roles and skills, a model per role, one usage header, and decision-level compression.

## 2. Scope of version 1

**Accounts**

- Four CLIs: `claude`, `codex`, `opencode`, `agy`. The app never reads, copies or stores a subscription token.
- One global subscription login per CLI, plus any number of named API-key accounts, added in Settings. A model uses your sign-in or one account of its AI (for OpenCode, of its provider); an account run is paid per use and needs no sign-in. A role's agents come from `claude`, `codex`, `agy`, and `opencode-go/` or `anthropic/` through OpenCode only (2026-12-27). **No account has been tried with a real key.**
- Not installed: a button to the official site, then sign in, check, ready. Login is checked at app start, before a run and after a failed run.

**Screens**

- Header: one item per AI with the lowest remaining share of its windows, or `?`. Hover or keyboard focus shows each window, its reset time and the AI's API accounts. OpenCode Go is read from its [usage address](https://opencode.ai/docs/console/go/) with a key you give the app once, kept encrypted with the macOS Keychain. Read again when a run ends (a limit hit included) and on a press. The use of API accounts is not read.
- Settings: accounts, the models a new feature's roles start with, the skills folder, and which plugins the skill index lists.
- Left panel (show/hide): projects and sessions. A project has a name, a local directory (required, fixed) and an editable brief. git is not required; the app recommends a GitHub repository so changes can be tracked.
- Right panel (show/hide; hidden, only a faint button at the window's edge is left, as for the projects panel, and it brings back the panel you closed): roles, with dots (green free, red working, gray needs fixing). Add from a searchable fixed list. Each role has an ordered list of models (AI, model, effort): drag or use the up and down keys to reorder; the first is the one used. A model on a pay-as-you-go account shows `[api]`. `pm` cannot be removed.
- Center: main chat, a working log per role, and agent-to-agent logs. Compression was replaced by `compact` and `new` ([sessions.md](sessions.md)); log views and deleting are not built.
- When the selected model fails or reaches its limit, choose Try again or Change models. The app waits for your choice.
- Deleting a project or session moves its app data to the Trash. Your directory is not touched.

**Default models** (a new session gets the four roles; its model lists are edited in the app)

| Default | Roles |
| --- | --- |
| Claude Sonnet | `dev` |
| Codex `gpt-6.3-astra` | `design` |
| OpenCode Go HY4 Flash | `qa` |
| Codex `gpt-6.2-sol` | `cybersecurity` |

## 3. App framework: Electron

TypeScript only, with `node-pty` and `xterm.js` for the terminal pane. Tauri is smaller but needs Rust, which is not installed. The main process runs CLIs and writes files. The window only displays: context isolation and sandbox on, no Node access, no remote content, checked messages between the two, and agent output shown as text.

## 4. Each CLI

Flags come from `--help` and docs, and for `agy` from tiny real runs on 2026-12-10 (agy 1.5.27). One real run on 2026-12-08 (the `pm` of that time on OpenCode, `dev` on Claude, then Codex, with a faked limit) finished a task across the handoff, so the run flags and the main events work for those three. Resuming a Claude or Codex role session has not been tried in the app, and **no limit message has been seen**, so limit detection is best effort. An `agy` role call has run through the app's adapter; a resume, a compaction and a topic have run only against stand-ins.

| CLI | Agent run (all permissions) | Login check | Sign in | Usage and limit |
| --- | --- | --- | --- | --- |
| claude | `-p --output-format stream-json --verbose --model --effort --disable-slash-commands --strict-mcp-config --add-dir --dangerously-skip-permissions` | `claude auth status` | `claude auth login` | Usage and reset time from the stream's `rate_limit_event`. Limit from the same event or the `rate_limit` error. |
| codex | `exec --json -C -m --add-dir --skip-git-repo-check --dangerously-bypass-approvals-and-sandbox` | `codex login status` | `codex login` | App server `account/rateLimits/read` |
| opencode | `run --format json --dir -m --variant --auto` | `opencode auth list` | `opencode auth login` | Usage from `GET /inference/go/v1/usage` with your key. Limit from errors. |
| agy | `-p --output-format stream-json --model --effort --disable-slash-commands --add-dir --dangerously-skip-permissions`, resume `--conversation` | `agy usage --json`; an unknown answer is tried | Interactive `agy` (unconfirmed) | `agy usage --json` |

- **Finding the CLIs:** resolve each binary through an interactive login shell, then known folders. A plain login shell misses `claude` and `opencode` on this Mac. Only `PATH` is taken from the shell: config-folder or proxy variables set in shell files are not seen.
- **Sign in:** in a terminal pane inside the app, so you can paste a code back. This pane is never recorded.
- **Account per run:** subscription runs have API-key variables removed. An account run gets one variable: `ANTHROPIC_API_KEY` (claude), `CODEX_API_KEY` (codex), `GEMINI_API_KEY` (agy), or for OpenCode its provider's (`OPENCODE_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`). Keys are stored encrypted by the macOS Keychain in `~/.ai-desktop/accounts/`, never sent to the window, and replaced by `[key]` if a CLI repeats one (best effort). Commands the agent runs can see it, and agents can edit the app's files, including which account a role uses. These variable names are from documentation and untested. Not removed from a sign-in run: Google's own variables (a Gemini base URL, `GOOGLE_APPLICATION_CREDENTIALS`, Vertex switches), if you have any set; whether `agy` reads them is not checked.

## 5. How work flows

**Files**, in `~/.ai-desktop/` (readable by you only). Folder names are made safe and unique.

```text
settings.yaml            default models, skills folder
skills/{role}.md         one complete file per role, no links
skills/index.md          other installed skills, one line per plugin
skills/index/{plugin}.md that plugin's skills and where each file is
commands/{name}.yaml     your changed and added commands (defaults ship inside the app)
{project}/project.yaml   name, directory, brief
{project}/{session}/
  config.yaml            roles, model lists, saved session ids
  queue.yaml             role calls not finished yet
  command.yaml           the running command: its steps, status and results
  command-{run}.log      one line per command event, without prompt or reply text
  worktrees/             checkouts: one per review model and one the building roles share
  conversation.yaml      main chat (written by the app)
  {role}.yaml            instruction, flow, request, response, decision, current step
  {role}-to-{role}.yaml  every @ and its answer (written by the app)
```

Agents can open all of these files.

**One call to a role**

- Each of the four roles keeps its own saved CLI session. A call resumes it and sends only what is new since that role's last call. The process ends after the answer.
- A role's first call, and any call after a change of AI or model, a compression or deletion of the chat, or a lost session, starts a new session from the files: role file, project brief, conversation (compressed at a size limit), that role's own file, the new message.
- `config.yaml` records each role's session id.
- **A fresh review is the exception:** a review step with `fresh: true` (`/review-issue`, `/review-pr`) runs the role in a new session each round, with its role file and its assignment only: no conversation and no other reviewer's report.
- Measured reuse on one resumed call (research.md section 9): Codex 99%, `agy` 82%, Claude 51%, OpenCode 39%. Recording these numbers per call is not built yet.

**What a role run loads**

A test run of Claude loaded your hooks, 5 MCP servers and 66 skills. Role runs load less, to make every call cheaper:

- **MCP servers:** off for Claude (`--strict-mcp-config`; turning some on per role is not built). `agy` has no per-run switch, so your own agy MCP servers and allow rules apply to its runs.
- **Global skills and slash commands:** off (Claude and `agy`: `--disable-slash-commands`). The role file replaces them and says so, because your global instructions point to dev-team skills. Other skills stay reachable through the skill index below.
- **Global instructions (`CLAUDE.md`) and hooks:** kept, as guardrails for full-permission runs. Check later what each hook adds.
- **Not used:** `--bare` and `--safe-mode`, which drop instructions and hooks; `--bare` also skips Keychain reads, which would likely break the subscription login.
- **Other CLIs:** `codex --ignore-user-config` and `opencode --pure` (no external plugins) are candidates. What else they drop is unchecked.

Step 2 compares one role call before and after. The saving is not measured yet.

**Who talks to whom**

- A message with no `@` goes to `dev`. You can `@` any role, or click one to talk to it directly.
- An agent gives another role work by ending its reply with `@role: request`. The app reads this only from the agent's final reply, never from files or command output, shows it in the chat, runs that role and logs both sides.
- Any role may `@` any other. Once the roles asked have answered, the role that asked runs again with their answers. At most 3 levels deep, one call asks again at most 5 times, and one message leads to at most 50 runs.
- Main chat members: `dev`, plus each role you or another role bring in (by `@` or `team_ask`). Members stay for the feature.
- Team discussion (`/discuss <topic>`): each member gives one view, then `dev` summarizes and asks you to decide. Those runs have no team tools and nothing they ask for runs. Not while a command is unfinished.
- Brainstorm (`/brainstorm`): the models you choose discuss a topic, each on a role if you give one, and `dev` sums up each round until they agree.
- `dev` also answers the app's own yes or no questions about a piece of work (does it change a screen, does it touch secrets).
- A message to a busy role queues, with an Interrupt button: the run stops, your message runs next in a new session, and it is told what the stopped run changed.
- One agent runs at a time per project folder (version 1 so far).

**Handoff after a limit**

- The app records progress while the run is going: files touched, commands, last message, worktree and branch. It then switches to the role's next model by itself. Nothing depends on the cut-off agent writing a last note.
- The new AI gets that record, the role file, the conversation, and in a git folder `git status` (including new files) and `git diff`.
- A model not available stays so until its reset time, 15 minutes, or `Try again`. If another model worked meanwhile, it starts a new session from the files.

**Permissions and parallel work**

- Agents can do everything. The skills are the control: agents may push a branch and open a PR, never push to the default branch, merge or deploy.
- Several agents can change files at once, each in its own git worktree, as the skills direct.
- A folder without git has no worktrees, so the app runs one agent at a time there.

**Role skills**

- Source: your dev-team skills folder (configurable): one standalone skill per role, with no shared rules and no links outside its folder.
- The app builds one file per role: the role's skill, with links to other roles as role names.
- A short app section at the end overrides how the host works: you are this role, give other roles work with `@` and ask them questions with `team_ask`, report in the skills' own report format, and end with the lines the app reads (`@role:`, `Verdict:`, `Part:`, `Needs owner:`, `Issue: #N`, `PR: #N`). No `pentest` role file is built.
- The dev-team installer only links the four skill folders and edits no instructions file. The app's first message still names the role.

**Workflow commands** (agreed in [Issue #2](https://github.com/pichpatch/ai-desktop/issues/2), which holds the full rules)

Only your own message starts a command. Each command is a readable file of steps and roles that you can change, copy, reset or add.

| Command | What runs |
| --- | --- |
| `/issue` | `dev` confirms the request and creates or resumes a draft from its own template, asking `design` and `cybersecurity` itself when needed. Then the review choice. |
| `/review-issue` | A fresh `qa` checks the body and its AC lines. `dev` fixes findings. A ready verdict on the current body sets `ready-to-implement`. |
| `/implement` | A ready Issue becomes `in-progress`. For a brief without an Issue, `dev` confirms the requirement and AC lines with you. `design` builds the components first when the work changes a screen. `dev` builds. `qa` tests and reviews; `dev` fixes. `cybersecurity` reviews sensitive work. Then `qa` pushes and opens the PR, ready for review. |
| `/review-pr` | A second look at any PR: a fresh `qa` always, `cybersecurity` for SEC requirements or on request, `design` for screen changes. `dev` fixes every finding. |
| `/brainstorm` | Chosen models discuss a topic until they agree. |
| `/my-doc` | Each role rewrites the documents it owns so they are true of the code today, in its own documents folder and layout: `design` first, since feature names come from its index, then `dev`, `cybersecurity` and `qa`. Each role then checks its own folder again, and `qa` checks all of them and opens the PR. A feature name after the command keeps the run to that feature. No code changes. |
| `/pentest` | Security reports findings as draft Issues. Start `/review-issue` separately. |

**Command execution**

- `commands.ts` validates YAML and expands nested commands. `command-run.ts` runs that snapshot and persists the current step in `command.yaml`. Local overrides continue to take precedence. Reset a customized command in Commands to adopt its new default.
- A `role` review can use `fresh: true` and an `include` map for conditional reviewers. Every participating role uses its selected model in an independent checkout. Reviewers start together. Each new head requires fresh verdicts. Three total rounds is the limit.
- A passing `/review-pr` marks a PR that is still a draft ready for review. The following `ask` step offers Run full test or Skip full test. Approval is valid for one head only. The `once: true` `qa` step stops on interruption. Dev fixes failures and reruns only the failed cases, recording the note in the PR. The app never merges.
- After a merge, `/implement merged #11` verifies PR 11, moves linked in-progress Issues to `waiting-to-deploy` and asks Dev for cleanup. Existing labels containing spaces need renaming in repositories that use them.
- A stopped implementation can resume from the same feature with its Issue number. Forks and default-branch PRs are refused.
- A command file with `branch: true` (`/my-doc`) runs its roles in a checkout of a new branch `ai-desktop/{command}-{run}`, as `/implement` does, and needs a GitHub remote and a signed-in `gh`.
- The skills folder holds each command as `{command}/command.yaml`, beside a `SKILL.md` that runs it in a session without the app. **Sync from the skills folder** lists each one whose text differs from the app's and takes the ticked ones as your command file, or removes your file when the folder's text is the default. A file the app refuses is left as it was and named. No role is pointed to a command's skill.
- `/brainstorm` retains its participant picker and discussion rounds.
- A pentest target other than `localhost`, `127.0.0.1`, `::1`, `*.localhost` or `*.test` starts only after you type `yes` and the target, again after a restart. Keeping to it and undoing test changes rest on the role skills.
- It waits for you at a question, a `Needs owner:` line, 60 agent runs, too few answers, the round limit or when no model is available, and sends a macOS notification when the app is not in front.

**Skill index** (other installed skills, since global skills are off)

- `index.md` has one line per group (your personal skills, and each enabled plugin) with its file and skill names. `index/{group}.md` lists each skill's description and the path of its `SKILL.md`. An agent reads them only when it needs something.
- Each role file has one fixed line pointing to `index.md`, so adding or removing a plugin does not change the cached start of a session.
- The app writes the index, with no agent or model, at startup and before a new role session, and rewrites only what changed. The old `my-*` skills are left out.
- Choosing which plugins agents may see comes with settings (#8).
- Skills only: a plugin's MCP servers, slash commands and hooks do not come with it, and a skill that needs them may not work.

## 6. Build order

| Step | What | Done when |
| --- | --- | --- |
| 0. Spikes | Tiny real runs per CLI. Uses some quota; I ask before each. | research.md records, per CLI: event format, login check, session-folder access, full-permission run, cache reuse on a second call, and the limit error (captured when one happens; until then, from docs) |
| 1. Prototype | One window and one terminal pane | Four CLIs show logged in, logged out, not installed or `unknown`; one CLI can be signed in and used in the pane; started from Finder it still finds them |
| 2. Core test | [#3](https://github.com/pichpatch/ai-desktop/issues/3): roles, project files, role skills, `@` routing, model lists and fallback | `pm` assigns a fixed small task; a fake limit stops `dev` halfway; the app moves `dev` to Codex; it finishes and the tests pass without you explaining again |
| 2b. Workflow | [#4](https://github.com/pichpatch/ai-desktop/issues/4) command engine, `/issue`, `/review-issue`; [#5](https://github.com/pichpatch/ai-desktop/issues/5) `/implement`, `/review-pr`; [#6](https://github.com/pichpatch/ai-desktop/issues/6) `/brainstorm`, `/pentest`, Commands screen | Each Issue's acceptance criteria |
| 3. Team | [#7](https://github.com/pichpatch/ai-desktop/issues/7): members, discussion, queue, juniors, skill index (log views and compression are not part of it) | Each line under "Screens" (except usage and popup) and "Who talks to whom" passes a check |
| 4. Rest | [#8](https://github.com/pichpatch/ai-desktop/issues/8): `agy`, usage header, API accounts, settings | All of section 2 passes |

If step 2 fails, stop and rethink.

**Edge cases, tested from step 2 on**

| Case | Behavior |
| --- | --- |
| App quits or crashes mid-run | Child processes are stopped; on restart the role shows interrupted, with Retry; queued messages are kept |
| Crash while writing a file | Write to a temporary file, then rename |
| Interrupt | Run stops, file changes stay, progress is recorded |
| Delete a project or session with running agents | Confirm, stop them, move to Trash |
| Limit during a run | Role turns gray; others keep working |

**Needed:** Node 22 and pnpm. Added after a trust check, at exact versions: `electron`, `node-pty`, `@xterm/xterm`, `@xterm/addon-fit`, `typescript`, `vitest`, `yaml`. `node-pty` ships ready-built binaries, so `@electron/rebuild` is not needed.

## 7. Risks

| Risk | What we do |
| --- | --- |
| Full permissions: nothing in the app stops a destructive command or a push to the default branch | Your choice; skills control it. GitHub branch protection would enforce the push rule. |
| A CLI does not report limits in a stable way | Match the error, and let you press "Switch" |
| Resumed calls still reuse little of the cache (Claude, OpenCode) | Record per call; look into it in step 2 |
| A small model writes `@` requests wrongly | Checked in step 2; change that role's model if so |
| Skills written for Claude Code behave differently in other CLIs | Checked in step 2 |
| CLI updates change flags or output | One adapter per CLI, version check, tests against recorded output |
| Logs hold whatever agents print, including secrets | Folder readable by you only; sign-in pane not recorded |
| Provider terms | research.md section 1. Your call for personal use. |

## 8. Out of scope

Version 1 only. The next step, a server used from a browser or phone, is in [plan-server.md](plan-server.md).

Windows and Linux, mobile, cloud sync, multiple users; reading or reusing login tokens; acting as a model proxy; several subscription accounts for one CLI; App Store, signing, auto-update; a built-in code editor.
