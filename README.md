# AI Desktop

A macOS and Windows app that drives the official `claude`, `codex`, `opencode` and `agy` CLIs as a team of four roles: `dev`, `design`, `qa` and `cybersecurity`. See [docs/plan.md](docs/plan.md).

## What exists today

- **Team:** projects and features, roles that work side by side, a chat per feature and one per project, a private chat with each role, questions between agents and per-role model selection. Each role keeps its memory in `.AI/{role}/*.md` in the project folder: a new session reads its skill, then those files, and compaction or a change of AI has the role rewrite them first. Select **Agents** to give a role a primary agent and up to three fallbacks, from `claude`, `codex`, `opencode-go` or Claude through OpenCode: a call starts with the primary and moves to the next one when it is not available or fails; with none left it waits for you. **Compact** on a role, or **Compact all**, has the roles rewrite those files and start again from them; a `/compact` you type goes to the role's CLI as it is. Runs use the CLIs with all permissions. Different roles work at the same time in the project folder, so two that edit the same file can overwrite each other; one role runs one call at a time, and a command's call in the project folder has it to itself. The app keeps its own copy of each role in two parts, **Skill** and **Documents**, taken once from the skills folder (`{role}/SKILL.md` and `{role}/docs.md`; other `.md` files beside them, such as coding rules, join the Skill) and edited under **Settings**; **Sync** shows which built-in roles and which commands (`{command}/command.yaml`) differ from the folder and replaces only the ones you tick. Each role has a documents folder in each project: before the role's first run there the app asks to create it (or lets you choose another), **Browse** under **Agents** changes it, and every role is told where the others keep theirs. Your own roles can be renamed: their documents folders stay, and their `.AI` memory follows the name. After a turn the app reports a document written into another role's folder, missing from an index or with a broken link (it blocks nothing, and sees only the files the CLI reports).
- **Skill index:** under **Settings → General**, lists the skills of `anthropics/skills`, `anthropics/claude-plugins-official` and `openai/plugins`. **Install** downloads one, with the whole plugin it is part of, into `~/.ai-desktop/plug-in` (pinned to a commit, checked against git's hashes, nothing executable); no CLI loads it on its own. Open a skill to read it and give it to a role, on one AI or any. Once installed you can edit its text (the original is kept), and `{BASE}` in it stands for `~/.ai-desktop/plug-in`, and a replace list per skill (its keys suggested from the skill's files) swaps other placeholders before it is sent; the role gets it in its next new session. Its scripts, if it has any, can be run by that role with full permissions. There is no rating: these sources have none.
- **Pushing:** your own CLI permission rules still apply to the agents. With a Claude Code rule such as `ask: git push` there is no one to ask, so a Claude role cannot push; `/implement` then waits for you to push the branch.
- **Chats:** each feature has its chat, and each project has **project chat** for talk about the project and its documents. Every role reads them. `@role` words at the start name who must answer, with suggestions as you type; without one, `design` answers first, unless it is clearly another role's task, and asks the others for what is theirs. The others only react with 👀 (through the `team_react` tool, or by replying `not related`). Answers go in a thread under your message; **Reply in thread** continues it with the roles in it. So each message calls every role, which uses more quota than calling one. A web address in the chat is a blue link that opens in your browser.
- **Private chats:** picking a role in the list shows your private chat with it, per feature: only that role reads it. It also links to the threads of the feature's and project's chat that the role replied in. Clicking a chat on the left, or **Show all roles**, goes back.
- **Reactions:** add 👀 👍 ✅ ❤️ 🎉 🤔 to any message; `:eyes:` and the like in a message show as emoji.
- **Documents:** **▤ Documents** under a project shows every `.md` file as a tree by folder, with search; links between documents open in place. Roles are told to start each document with a block of `title`, `summary`, `owner`, `feature`, `updated`, `verified` (the commit it was checked against) and `code` (the files it describes). The tree and its search use it, and an open document links to the same feature's documents in the other roles' folders; a file without a title and summary is marked **no template**, and one a role changes is reported. Roles are also told to answer a question from the index and one document, and to read code only where `git log {verified}.. -- {code}` shows a change. Which folder a role writes in is still an instruction and a report, not something the app blocks.
- **Sub-agents:** each role has helpers it can hand work to, set on its page under **Settings** (dev starts with `poc`, `feature` and `logic`; your own roles with none), each with a model of its own or the role's. A model applies when the role runs on the CLI that has it. Claude, Codex and OpenCode are given them; agy is not.
- **Your own roles:** under **Settings**, give a role a name and write its skill. It joins the Roles panel and works like the built-in ones; your roles are kept in `~/.ai-desktop/roles/`. **Refresh skill**, under a role's **Agents**, clears its session and starts a new one from its skill, its `.AI` files and the conversation.
- **Chat:** messages show as markdown with mermaid diagrams, YAML, JSON and HTML (preview on request, in a frame that runs no script), each with its time. While a role works you see loading dots and, on Claude and agy, the reply as it is written; Codex and OpenCode show each message when it is finished. `R:` / `W:` are the tokens read (cached included) and written, per reply and per role in the feature.
- **Commands:** `/issue`, `/review-issue`, `/implement`, `/review-pr`, `/brainstorm`, `/my-doc` and `/pentest`, with a step bar, one selected model per reviewer, and your own command files in `~/.ai-desktop/commands/`. The dev-team skills folder holds the same commands as skills, so they also run in a plain CLI session, where its `launcher` skill is the project manager in place of this app's chat (no role here is pointed to it); **Sync** takes a command changed there. `/implement` builds on its own branch in a separate checkout: `dev` builds, `qa` tests and reviews, `cybersecurity` reviews sensitive work, then `qa` opens the PR ready for review. `/review-pr` is a second, fresh review of any PR, and offers one optional full test. `/my-doc` has each role rewrite the documents it owns, on a branch of their own: true of the code today, in the files its **Documents** part lists, each with the template block and today's date, and listed in its folder's index; `qa` then opens the PR. `/my-doc payment` keeps to one feature. It changes no code. Nothing merges. `/pentest` starts at once only on this machine's own names; for any other target you type a yes naming it. The **Commands** screen edits, copies, adds, resets and deletes command files. The GitHub commands need a git project with a GitHub remote and a signed-in `gh`.
- **CLIs:** login status, remaining usage and one terminal, to sign in or use a CLI by hand. For OpenCode Go's 5 hour, weekly and monthly usage, press **Add usage key** and enter your key: it is kept encrypted with your macOS Keychain, sent only to OpenCode's usage address, and removed with **Forget key**. Agents run with all permissions, so treat that encryption as protection from casual reading, not from an agent.
- **Settings:** named API keys (kept encrypted by your macOS Keychain; a model on one is paid per use and shows `[api]`; none has been tried with a real key), the models new features start with, and the skills folder. The bottom of the Roles panel shows what is left of each AI.

The app keeps its files in `~/.ai-desktop/`. Role files are built from your dev-team skills folder (`~/Documents/code/dev-team/skills` unless you choose another in Settings).

## Run

Needs Node 22 and pnpm (`npm install -g pnpm`). The same commands work on macOS and Windows; Windows also needs [Git](https://git-scm.com/download/win).

```bash
pnpm install
```

```bash
pnpm start
```

### Windows installer

```bash
pnpm dist:win
```

Writes `release/AI-Desktop-Setup-{version}.exe`, which installs the app for your user, and `release/win-unpacked/AI Desktop.exe`, which runs without installing. Neither is signed, so Windows SmartScreen can warn: **More info**, then **Run anyway**.

On Windows, keys are encrypted by Windows for your user in place of the Keychain, and **Stop** ends a CLI and its programs at once, without asking them first. Small tools of Git's own shell, such as `sleep`, can go on until they end by themselves.

## Check

```bash
pnpm test
```

```bash
pnpm smoke
```

```bash
pnpm smoke:team
```

`pnpm smoke` opens the app as Finder would (on Windows, directly), reads the four statuses, opens the Claude terminal, presses an arrow key, stops it, then quits with a terminal open and checks that nothing is left running. It signs in to nothing and sends no prompt. It saves screenshots, which can show your account name, to a private temporary folder that it prints.

`pnpm smoke:team` drives the Team view with stand-in CLIs in a temporary folder: no model, quota or real project is used.

## Real handoff check

This one uses your subscriptions (OpenCode Go, Claude, Codex) and runs agents with all permissions in a temporary folder, which is not a sandbox. It sends one message to `dev`, fakes a limit while it is on Claude, and checks that Codex finishes the task.

```bash
pnpm build && pnpm exec electron scripts/real-handoff.cjs <your dev-team skills folder>
```

## Code

| File | What it does |
| --- | --- |
| `src/main/main.ts` | Window, CLI status and terminal requests |
| `src/main/clis.ts`, `env.ts`, `status.ts`, `usage.ts`, `terminal.ts`, `page.ts` | The four CLIs: finding them, login status, usage, the terminal |
| `src/main/team/engine.ts` | Who runs next, the `@` chain and its limits, direct chat and model handoff |
| `src/main/team/adapters.ts`, `runner.ts` | Each CLI's run arguments and events; the child process |
| `src/main/team/meter.ts` | Replies in progress, and each role's token count |
| `src/main/team/context.ts` | A role's context files in `.AI/{role}/`: reading them and asking a role to rewrite them |
| `src/main/team/prompt.ts`, `mentions.ts`, `roles.ts` | What a role is sent, who a message is for, the four roles and their default models |
| `src/main/team/store.ts`, `skills.ts` | The app's YAML files; building one file per role |
| `src/main/team/commands.ts`, `command-run.ts` | Command files and their load checks; running steps, review rounds and questions to you |
| `src/main/team/discuss.ts` | Who takes part in a discussion, and whether a pentest target is local |
| `src/main/team/consult.ts`, `endings.ts`, `github.ts` | One answer from one review model; the reply lines a command reads; `git` and `gh` |
| `src/main/team/app.ts`, `ipc.ts` | Joining the engine to the real CLIs, git and the window |
| `src/renderer/renderer.ts`, `team.ts`, `commands.ts` | The CLIs view, the Team view and the Commands screen |
| `src/renderer/markdown.ts` | Showing a message: markdown, diagrams and code blocks |
