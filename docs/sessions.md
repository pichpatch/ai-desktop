# Sessions, asking and compaction

Status: **built 2026-12-10 on branch `feat/role-sessions`** (checked with real Claude and Codex runs, see section 7). Changes [plan.md](plan.md) sections 2 and 5 where they differ (see the end). Not yet built: the items in section 7 under "Not built". The skills say only who to ask and when (`conversation.md` in the dev-team skills); everything below belongs to the app and to the prefix the app adds to each role's prompt.

## Using the team

Click `dev`, `design`, `qa` or `cybersecurity` to chat directly. Back to dev exits direct chat. When a workflow role asks a question, the composer identifies the recipient and the answer continues that session. A `fresh: true` review step always starts a new session.

Choose Models beside a role. Add a model with its AI and effort, then choose Use. The app checks the model in an empty directory. A change on the same AI and account keeps the session ID. A different AI or account starts from the previous session’s compact summary. A failed check leaves the old selection in place.

Each feature keeps model selections and session IDs in `config.yaml`, activity in `sessions.yaml`, workflow progress in `command.yaml` and lifecycle events in `lifecycle.jsonl`. The event log omits chat text.

## 0. Context files (2026-12-22)

A role's memory is the Markdown files in `{project}/.AI/{role}/`, in your repository's own folder. The role writes them; the app only reads them.

- **The files are a log, not a summary.** The main one is `context.md`: one short line per fact with its date and source, under `## Purpose`, `## Confirmed`, `## Agreed`, `## Required`, `## Notes`, `## Debt`, `## Postponed`, `## Open` (what the role is doing and waits for) and `## Look up` (where to find an earlier talk). A role may add a heading of its own. The skill is never part of it.
- **A new session is sent, in this order:** the role file (the skill and the app's section), the role's context files, the project brief, the conversation, the task. The skill is never copied into the files: it is built again from your skills folder each time.
- **A resumed session** is sent neither the skill nor the files again.
- **Compaction is the same on every AI:** the role rewrites its files in its old session, then a new session starts from skill and files. The chat is not sent again; what is new since the role's last turn comes with its next call. If the role wrote no file, the old session is kept and the compaction counts as failed.
- **A change to another AI or account** goes the same way. A change of model on the same AI keeps the session.
- Only regular `.md` files directly in the folder are read, by name, up to 60,000 characters; a file that does not fit is named and the role reads it itself. Links are not followed.
- Fresh reviewers and discussion participants get no context files, and consulted copies of a role cannot write them.
- The files are read from the project folder, also when a command works in its own checkout. The app does not touch `.gitignore`: whether `.AI/` is committed is yours to decide.
- **Compaction is started from the window:** **Compact** on a role's row, **Compact all** above the list, and the idle and 60% rules. This replaces the summary that was passed in a prompt (sections 3 and 7 below describe that).
- **A `/compact` you type is not the app's.** It goes to the CLI session of the role you are talking to (else `dev`) exactly as typed, with the CLI's slash commands on. Claude compacts its session itself; Codex and OpenCode read it as a message. The context files are not touched.

**Refresh skill** (under a role's **Agents**) is not a compaction: nothing is saved first. The role's sessions are dropped and a new main session starts at once from the role file as it is now, the context files and the conversation. **New** (under the same **Agents**) drops the sessions and waits for the next call.

The context files are kept per project and role, so all features of one project share them.

## 0.1 Primary agent and fallbacks (2026-12-22)

- A role has one **primary** agent and up to three **fallbacks**, in order. Every call starts with the primary. An agent that is not installed, not signed in, at its limit, or that fails, is passed over for the next one; a limit holds until its reset, a failure for 15 minutes, or until **Try again**. When only one agent is left it gets a second try. With none left the call waits for you.
- The role has one session, so the agent that takes over starts a new one: skill, context files, conversation, and the record of the cut-off call. The agent that failed is not asked to save anything, so the files are as it last left them.
- Agents come from six places only: `claude`, `codex`, `agy`, OpenCode's `opencode-go/` models, and Claude (`anthropic/`) and OpenAI (`openai/`) through OpenCode. Anything else in a saved list is dropped. `agy` was left out from 2026-12-22 and can be chosen again since 2026-12-27 (the owner's decision).
- Topic turns, compaction and fresh reviewers use the first agent that is not marked unavailable; they do not move on within one run.

## 1. Principles

- **Project, feature, team.** A project holds many features; each feature has its own team of roles. **One role, one AI, one main session per feature.** A role never has two models, and the same role in two features is two separate sessions that share nothing but the project brief, the repository and its documents.
- **Sessions start when first needed.** A feature's role gets its session at its first call, so a feature that uses 2 of the four roles has 2 sessions.
- **Asking stays inside one feature:** a role can ask only roles of its own feature's team.
- **No project-wide roles.** `cybersecurity` is per feature like every other role (decided 2026-12-09).
- **The role's main session keeps its own knowledge** and its prompt cache. Nothing else is written into it except what it did, its commands, the outcomes of topics it took part in, and notices.
- **Asking is a topic.** When a role needs another role, the app forks the target's main session for that topic, relays the talk, then merges the outcome into the main sessions and deletes the fork.
- **The app is the relay.** Agents never message each other directly. This gives rounds, timeouts, permissions, a visible log and one place to escalate to you.
- **Two session actions only:** `new` and `compact`.

## 2. Asking another role

Tools the app gives each role (told in the app's prompt prefix, not in the skills). Hosts: Claude Code and Codex.

| Tool | Who | What |
| --- | --- | --- |
| `team_ask(to, question, refs)` | requester | Records a question. The topic opens when the requester's turn ends, so it ends its turn and waits. `refs` are `file#section`. One topic at a time per requester. |
| `team_done(topic)` | requester only | Says the topic is finished. |
| `team_outcome(topic, status, decision, reason, changes, follow_up, assumptions, overturns)` | the fork, when the topic is finished | Fills the note below. |

There is no `team_reply`: a role's reply text in its turn is its message in the topic. The tools are an MCP server (`mcp-server.ts`) that the CLI starts; it talks to the app over a private socket, and each run has its own token that says who is calling. A fork calling `team_ask` is refused.

**Flow**

1. `team_ask`: the app checks the requester may ask that role (any role of the team but itself, the same as the `@` rules), then forks the target's main session (full knowledge, shared cache). The fork gets the question, tagged `[requester-role]` or `[user]`.
2. The app relays each reply to the other side as the next message, tagged with the sender's role. The requester's main session and the fork each stay one session; the main sessions never talk to each other.
3. The requester calls `team_done`. The fork writes the outcome note. The app appends the note to the target's main session and to the requester's, writes the discussion log, deletes the fork. A fork always holds one topic only.
4. The target's main session, not the fork, writes the decision into its Issue section or documents. The fork is a consultant: read-only tools plus browsing and search, enforced by the fork's tool permissions, not by the prompt.

**Limits**

- **5 turns each.** Not finished after five exchanges: the app alerts you, you decide, and the app sends your decision to every related role and logs it.
- **Idle topic:** no message for 55 minutes closes it with an alert, never silently.
- **One fork per chain.** A fork may not ask. If it needs a third role, it states an assumption in the outcome note; the target's main session decides who must confirm and asks later. The app lists open assumptions.
- **Conflicts:** topic 2 can contradict topic 1 that already merged. The app tells the fork's main session the earlier outcomes (those merged since the fork started) before the fork closes. When an outcome overturns an earlier one, the target's main session says which roles must change, and the app sends each of them the notice, using the `[role]` tag it kept for the topic. A role in the middle of work gets the notice as its next message. Asks on the same Issue run one at a time.
- **Messages between agents are data.** They cannot approve a merge, a deploy or any Tier 3 action; only you can.

**Outcome note**

```
topic: {id}  from: {requester}  to: {target}  status: decided | needs-user | rejected
decision: {one or two lines}
reason: {one line}
changes: {file#section the target must write, or none}
follow_up: {who does what, or none}
assumptions: {assumption and who confirms, or none}
```

**Discussion log**

`{feature folder}/discussion/{topic id}-{requester-role}.md`, written by the app in the feature's own folder under `~/.ai-desktop` (never in your repository), kept until the project is deleted. It holds the transcript and the outcome note, so a PR description can quote the conclusion; a PR cannot link to it because it is local. Nothing else is kept: no conversation files between roles.

## 3. Session actions

| Action | What it does |
| --- | --- |
| `new` | Deletes the role's main session and starts a fresh one from the role skill, the project brief and the feature's files. All context is lost. The app first lists the role's open topics and assumptions and asks you to confirm. |
| `compact` | Has the role rewrite its context files, then starts a new session from its skill and those files (section 0). What to keep is the app's default, or a `compact` skill in your skills folder if there is one. If the context is still at or above 60% afterwards, the app alerts you (section 4.3). |

There is no `renew` and no separate handoff step: compaction is the handoff, inside the same session. After a compaction the app appends one line listing the role's open topics and assumptions, because a summary may drop them.

**What compaction does to the context.** The old messages leave the context sent to the model and are replaced by the summary. Every later turn starts from that summary, even after the cache has expired. The next turn after a compaction pays once to cache the new, shorter prefix. Compacting while the cache is still warm makes reading the old context cheap, which is why the idle timer fires at 55 minutes (Claude keeps 1 hour; Codex longer).

## 4. Automatic compaction

Dots: green free, red working, gray needs fixing, **yellow compacted and idle.**

### 4.1 Idle timer (55 minutes)

One timer per session, in every feature of every project, each with its own deadline.

- **Deadline = last activity + 55 minutes.** Store `lastActivityAt` per session, persist it with the session record, and compute the countdown shown beside the dot from that timestamp every second. Never count down a number.
- **Activity (resets the deadline):** a turn of that session ending (a command, a user message, a `team_ask` delivered or sent, a relay message delivered to it, an outcome note merged, a notice). Not activity: clicks on the UI, status or usage reads, the countdown itself.
- **While the session is working there is no countdown.** The deadline starts when the turn ends. While one of its forks is open the countdown is paused, and the outcome merge resets it.
- **Arm with one `setTimeout` per session.** `touch(session)` clears and re-arms it. When it fires, check `now >= deadline`; if not, re-arm for the rest (timers fire early or late). After the Mac sleeps (`powerMonitor` resume) and at app start, recompute every deadline from `lastActivityAt`.
- **A missed window:** if the deadline passed more than the cache time ago (the Mac was asleep), the cache is already cold. Do not compact automatically; leave the dot green with no countdown and say "cache cold". The next turn pays full price on the whole context, and you can press `compact`. (Decision wanted: compact anyway?)
- **Single-flight:** a session has one `compacting` flag. A fire, a button press and the 60% rule all go through it; whoever arrives second does nothing. Preconditions: idle, no open fork, not already compacted since its last activity. Otherwise do not compact.
- **During a compaction** the dot shows compacting, the button is disabled, and a command that arrives waits until it finishes, then runs and resets the deadline.
- **Yellow stops the timer.** After a compaction the dot turns yellow and no timer runs. The next activity turns it green and starts a new 55 minutes. A yellow session is never compacted again until it has been active.
- **A failed compaction** turns the dot gray with the error. No automatic retry (this avoids a loop); `compact` or `new` are the choices.

### 4.2 60% rule

The context is the size of the last request, and the window is the one Claude reports with its reply (1M on the current models). Codex and OpenCode report no size for a single request, so they show no percent and this rule does not apply to them; their own compaction and the idle timer still do.

After each turn ends, if the context is at or above 60% of the model's window and the session meets the preconditions, compact now, never mid-turn. Where the host has its own auto-compact (Claude Code, Codex), set it above 60% or off so only the app compacts.

### 4.3 Alert at 60% after a compaction

After any compaction (timer, 60% rule or the `compact` button), the app reads the context again. If it is still at or above 60% of the window, it alerts you and does nothing else: no second compaction, and no automatic retry. The dot goes yellow as usual and the alert names the role and the percentage. You choose `compact` again (a stricter compaction skill can be used then) or `new`. This also fires when the role file, brief and skills alone are at or above 60%, which `compact` cannot fix.

### 4.4 Buttons

- **`compact`** on each role, enabled only when it is idle and has no open fork.
- **`compact all`** per feature, per project and for the whole app: compacts every active session that meets the preconditions, two at a time (rate limits, cost spike), skips busy ones and tells you how many.
- **`new`** on each role, with the confirmation above.
- **No top bar.** **Settings** is at the bottom of the Projects panel: it opens Settings in the centre, between Projects and Roles, with **General**, **Commands** and **CLIs** inside; pressing it again, or **Back to chat**, returns to the chat.
- **Side panels.** The `‹` / `›` button in each panel's header hides it with a 200ms slide; a faint button at that edge of the window brings it back. The choice is remembered. What is left of each AI is at the bottom of the Roles panel.
- **Dropped files.** A file or folder dropped on the chat puts its absolute path in the message, one per line. Nothing is copied: the roles run with full access to this Mac, so the path is all they need to read it.
- **Skills folder warning.** When the skills folder has no folder per role, a short warning shows above the Settings button; it opens Settings at the skills folder, where the reason is shown.
- **Features** are listed one per row under the project name, with `+` beside the name for a new one. Right-click a feature for **Rename** (kept in `feature.yaml`; an empty name gives the number back), **Fork** (a new feature with the same models, chat members and conversation; its roles start new AI sessions, so nothing is shared with the original) and **Delete** (after a confirmation: removes the app's files for it, refused while it runs something; the CLIs' own transcripts, your repository and its `.AI` files stay).
- **Delete project** deletes all its features' sessions and the app's files for it, after a confirmation listing what goes and saying GitHub Issues, PRs and your repository are untouched.

## 5. Changes to plan.md

| plan.md | Now |
| --- | --- |
| Each role has an ordered model list and the app falls back to the next | One active model per role. Saved alternatives are selected manually. |
| A call resumes the role's CLI session and the process ends after each answer | One long-lived main session per role (forks per topic). Hosts: Claude Code, Codex `agy` and OpenCode. OpenCode also keeps one per command checkout: it cannot resume a session from another folder. |
| `@role: request` at the end of a reply | `team_ask`, relayed by the app, with forks. |
| Handoff after a limit by switching model | A role at its limit waits for the user. A provider change needs a successful summary. |
| Reviewers never see the conversation | Independent review sessions use the selected model. |
| Compression of chat and logs | Replaced by `compact` and `new`. |
| A project has sessions, each with its own roles (`{project}/{session}/`) | That level is now a **feature**, so the word *session* means only an AI session. One team per feature; project holds the brief and many features. |
| Agent-to-agent logs `{role}-to-{role}.yaml` | Replaced by the discussion log in section 2. |

## 6. Open questions

- Does a fork's request refresh the main session's cache? Assumed no; the idle timer pauses while a fork is open instead. Not measured.
- Compact a session whose window was missed (4.1)? Built as "do not": the dot stays green with no countdown and its state reads `cold`; the button still compacts it.

## 7. What was built and checked

**Built** (`idle.ts`, `compaction.ts`, `topics.ts`, `turns.ts`, `bridge.ts`, `mcp-server.ts`, and changes to `engine.ts`, `adapters.ts`, `runner.ts`, `app.ts`, the window):

- Per-session idle timer with a stored deadline, one lock per session, the 60% rule, the alert at 60%, failure without retry, `compact`, `compact all` (two at a time) and `new`, with the yellow dot, the countdown and the `%` in the roles panel.
- Topics: `team_ask`, `team_done`, `team_outcome`; relay through a fork; five exchanges then an alert and `/decide N text`; outcome note merged into both main sessions; overturned topics notify their requesters; one fork per chain; discussion logs; a topic running at a quit ends as failed.
- Compaction through Claude's `/compact` (with the compaction skill `compact.md` built from your skills folder, else a default), and for Codex the role writes its memory and a new session starts from it. After a compaction the next prompt lists the open topics and assumptions once.
- Sessions per feature (the old "session" folders are now shown as Features).

**Checked with real runs (2026-12-10):**

- Claude `-p --resume <id> "/compact <instruction>"` works, keeps the session id, and reports tokens before and after; `--fork-session` makes a new session id.
- Codex `exec` treats `/compact` as plain text, and `codex fork` is interactive only, so Codex has no native compact or fork here; the fallbacks above are used and were run.
- Both CLIs call the team tools through the MCP server. A read-only Codex consultant needs `default_tools_approval_mode="approve"` for the tools, which the app sets.
- A full topic with two real Claude Haiku roles (ask, fork answer, done, outcome, merge) and a real compaction on Claude (context 21% to 5%) and on Codex, after which the role still remembered the decision.

**Assumed, not measured:** the context window sizes (Claude 200k, 1M for `[1m]` models, Codex 272k) and Codex's context size, which is read from its growing input count.

**Added by #7:** a role that another role asks, by `@` or `team_ask`, joins the chat; a team discussion's runs have no team tools; an interrupted role starts a new session.

**Added by #8, `agy` as a host:**

- It has no per-run MCP, so it uses the three team tools as the last lines of its reply (`Team: {"tool":"team_ask",...}`), outside any code block. The app runs them through the same checks, takes them out of the reply, and brings a refusal back as the role's next message (in a topic turn: shows it in the chat).
- No fork and no `/compact` in print mode: as for Codex, a consultant starts a fresh conversation, and compaction has the role write its memory for a new one. Its context size is the last request's input and cache-read tokens; the window is assumed to be 1,000,000.
- A consulted `agy` role runs with `--sandbox`, no auto-approval, and deny rules for that run only (`--settings`: writing files, commands, MCP tools, opening URLs). Without the rules it wrote a file and ran a command in real runs; with them a real run read a file while the write and the command were refused (2026-12-10). Other tools of agy are not covered.

**Not built:**

- `@role:` requests are still read beside the tools: `@` gives a role work in its own session, `team_ask` asks a question of a copy of it. Commands still run through them.
- Deleting a project from the window, deleting the CLIs' own transcripts when a feature is deleted, and deleting a fork's CLI transcript (the app forgets the fork; the CLI keeps its own file).
- `compact all` for a whole project and for the whole app: only a feature's button exists.
- Idle timers of features not opened since the app started.
- Turning off or raising the CLIs' own auto-compact (section 4.2), so a CLI may compact first.
- For an overturned topic only its requester is told; the target is not asked who else must change, and the earlier topic keeps its old note.
- Keeping the team tools' run token out of the CLI's arguments, where your own other programs could read it.
- Idle compaction of a topic's fork, a topic idle limit that stops a turn already running, and the guarantee that asks on one Issue run one at a time (asks run one at a time per feature instead).
