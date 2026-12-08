# AI Desktop

A macOS app that drives the official `claude`, `codex`, `opencode` and `agy` CLIs. See [docs/plan.md](docs/plan.md).

## What exists today

- Projects and sessions with a chat: a message goes to `pm`, or to the roles you `@`. A role asks another by ending its reply with `@role:`.
- 16 roles, each with an ordered list of models (`claude`, `codex`, `opencode`). When one is not available, the next takes over from the app's own record.
- Login status and usage of the four CLIs, and one terminal pane.

Not built yet: the commands (`/issue`, `/implement` and others), queue, compression and `agy` runs.

**Agents run with every permission** (no approval prompts), in the project folder. The role skills are the only control.

## Setting up roles

Role files are built from your dev-team skills folder, one skill per role. The default is `~/Documents/code/dev-team/skills`; choose another with **Skills folder…**. The app's files are in `~/.ai-desktop/`, readable by you only.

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

`pnpm smoke` opens the app as Finder would, creates a project in a throwaway folder and gets a reply from a fake `pm` (no model is called), reads the four statuses, opens the Claude terminal, presses an arrow key, stops it, then quits with a terminal open and checks that nothing is left running. It signs in to nothing and sends no prompt. It saves screenshots, which can show your account name, to a private temporary folder that it prints.

## Code

| File | What it holds |
| --- | --- |
| `src/main/engine.ts` | Runs a message through the roles: `@` routing, chain limits, model fallback |
| `src/main/roles.ts` | The roles, default models, who may call whom, reading `@` |
| `src/main/agents.ts` | How each CLI is run, read and stopped |
| `src/main/models.ts` | Model lists, the `[api]` label, models that are away |
| `src/main/prompt.ts` | What a role is sent, and the handoff after a cut-off run |
| `src/main/skills.ts` | Builds the role files from the skills folder |
| `src/main/store.ts`, `files.ts` | The YAML files in `~/.ai-desktop/` |
| `src/main/runtime.ts`, `team-ipc.ts` | The real CLIs, and the window's requests |
| `src/main/clis.ts`, `status.ts`, `usage.ts`, `terminal.ts`, `env.ts` | Login status, usage, terminal pane |
| `src/renderer/` | The window: `team.ts` (projects, chat, roles), `renderer.ts` (accounts, terminal) |
