# AI Desktop

A macOS app that drives the official `claude`, `codex`, `opencode` and `agy` CLIs as a team of roles. See [docs/plan.md](docs/plan.md).

## What exists today

- **Team:** projects and sessions, direct role chat, questions between agents and per-role model selection. Select **Models** and **Use** to switch. Failed calls wait for your choice. Runs use `claude`, `codex`, `opencode` or `agy` with all permissions, one agent at a time per project folder.
- **Pushing:** your own CLI permission rules still apply to the agents. With a Claude Code rule such as `ask: git push` there is no one to ask, so a Claude role cannot push; `/implement` then waits for you to push the branch.
- **Commands:** `/issue`, `/review-issue`, `/implement`, `/review-pr`, `/brainstorm` and `/pentest`, with a step bar, one selected model per reviewer, and your own command files in `~/.ai-desktop/commands/`. `/implement` builds on its own branch in a separate checkout, opens a draft PR and marks it ready after the reviews. It then offers one optional full test. It never merges. `/pentest` starts at once only on this machine's own names; for any other target you type a yes naming it. The **Commands** screen edits, copies, adds, resets and deletes command files. The GitHub commands need a git project with a GitHub remote and a signed-in `gh`.
- **CLIs:** login status, remaining usage and one terminal, to sign in or use a CLI by hand. For OpenCode Go's 5 hour, weekly and monthly usage, press **Add usage key** and enter your key: it is kept encrypted with your macOS Keychain, sent only to OpenCode's usage address, and removed with **Forget key**. Agents run with all permissions, so treat that encryption as protection from casual reading, not from an agent.
- **Settings:** named API keys (kept encrypted by your macOS Keychain; a model on one is paid per use and shows `[api]`; none has been tried with a real key), the models new features start with, the skills folder, and which plugins the skill index lists. The header shows what is left of each AI.

The app keeps its files in `~/.ai-desktop/`. Role files are built from your dev-team skills folder (`~/Documents/code/dev-team/skills` unless you choose another in Settings).

## Run

Needs Node 22 and pnpm.

```bash
pnpm install
```

```bash
pnpm start
```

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

`pnpm smoke` opens the app as Finder would, reads the four statuses, opens the Claude terminal, presses an arrow key, stops it, then quits with a terminal open and checks that nothing is left running. It signs in to nothing and sends no prompt. It saves screenshots, which can show your account name, to a private temporary folder that it prints.

`pnpm smoke:team` drives the Team view with stand-in CLIs in a temporary folder: no model, quota or real project is used.

## Real handoff check

This one uses your subscriptions (OpenCode Go, Claude, Codex) and runs agents with all permissions in a temporary folder, which is not a sandbox. It sends one message to `pm`, fakes a limit while `dev` is on Claude, and checks that Codex finishes the task.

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
| `src/main/team/prompt.ts`, `mentions.ts`, `roles.ts` | What a role is sent, who a message is for, the 16 roles and their default models |
| `src/main/team/store.ts`, `skills.ts` | The app's YAML files; building one file per role |
| `src/main/team/commands.ts`, `command-run.ts` | Command files and their load checks; running steps, review rounds and questions to you |
| `src/main/team/discuss.ts` | Who takes part in a discussion, and whether a pentest target is local |
| `src/main/team/consult.ts`, `endings.ts`, `github.ts` | One answer from one review model; the reply lines a command reads; `git` and `gh` |
| `src/main/team/app.ts`, `ipc.ts` | Joining the engine to the real CLIs, git and the window |
| `src/renderer/renderer.ts`, `team.ts`, `commands.ts` | The CLIs view, the Team view and the Commands screen |
