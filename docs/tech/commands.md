---
title: Commands
summary: The command file format, where commands load from, the load checks, the built-in commands and the Commands screen
owner: dev
feature: commands
updated: 2026-12-23
verified: fbe2019
code: src/main/team/commands.ts, src/renderer/commands.ts, src/main/team/app.ts
---

# Commands

Business rules: [../business/commands.md](../business/commands.md) (owner: design).

## Purpose

A command is a slash word you type in a feature chat, such as `/implement #12`. It runs a fixed list of steps: roles write, roles review, models discuss, and the app asks you questions. Each command is a YAML file you can read, change, copy, reset or add on the Commands screen. How a command runs is in [commands-run.md](commands-run.md).

## Depends on

- [commands-run.md](commands-run.md): the run engine that executes the steps.
- [skill-index.md](skill-index.md): role names (`isRole`) and the skills folder that Sync reads.
- [chats.md](chats.md): the message box that starts a command, and the built-in `/discuss` and `/decide`.
- [clis-and-accounts.md](clis-and-accounts.md): the models that do the steps.
- `~/.ai-desktop/commands/`: your own command files.
- The dev-team skills folder (setting `skillsFolder` in `~/.ai-desktop/settings.yaml`, default `~/Documents/code/dev-team/skills`).

## Where the code is

| Part | `path:symbol` |
|---|---|
| Schema types | `src/main/team/commands.ts:Command`, `RoleStep`, `DiscussStep`, `AskStep`, `RunStep` |
| Built-in command texts | `src/main/team/commands.ts:DEFAULTS` |
| Parse and check one file | `src/main/team/commands.ts:parseCommand` |
| Chain check (`run`, `otherwise`) | `src/main/team/commands.ts:chainProblem` |
| Load defaults plus your files | `src/main/team/commands.ts:loadCommands` |
| Save, remove, list | `src/main/team/commands.ts:saveCommand`, `removeCommand`, `commandList` |
| Commands in the skills folder | `src/main/team/commands.ts:folderCommands`, `takeCommand`, `commandText` |
| Nested commands expanded | `src/main/team/commands.ts:flatten` |
| Sync from the skills folder | `src/main/team/app.ts:TeamApp.syncChanges`, `TeamApp.sync` |
| Screen actions in main | `src/main/team/app.ts:TeamApp.commandFiles`, `TeamApp.saveCommand`, `TeamApp.removeCommand` |
| Commands listed in the chat's `/` menu | `src/main/team/app.ts:TeamApp.view` |
| Commands screen | `src/renderer/commands.ts` (`showCommand`, `drawCommandFiles`, `saveCommandText`, `removeOpenedCommand`) |

## How it works

**Where commands come from.** `loadCommands` starts from `DEFAULTS`, which ship inside the app. Each `{name}.yaml` in `~/.ai-desktop/commands/` replaces the default of the same name or adds a new command. Every text is parsed. A refused file removes its command until it is fixed, so an old default never runs in its place. Then `chainProblem` runs on every command, repeating until nothing changes, because removing one command can break another that runs it.

**The skills folder.** `folderCommands` reads `{skillsFolder}/{name}/command.yaml` (`COMMAND_FILE`). The app never runs those directly. **Sync from the skills folder** (`TeamApp.syncChanges`) lists each one whose text differs from `commandText` (your file, else the default). For each ticked `/name`, `takeCommand` saves it as your file, or deletes your file when the folder's text equals the default. A refused file is left as it was and named in the error.

**Starting.** Only a message you type that matches `/name rest` starts a command (`TeamApp.send` calls `CommandRunner.start`). Agents cannot start one.

**Nesting.** A `run` step puts another command's steps in place. `flatten` does this at start and adds the `when` conditions of the outer step to each inner step. Each flat step has `branch: true` when its own command takes `pr`, has `requires_label`, or has `branch: true`.

### File format

Top keys: `name`, `about`, `takes`, `requires_label`, `otherwise`, `branch`, `steps`. Any other key is refused.

- `name`: small letters, digits, dashes, 1 to 40 characters (`NAME`); must equal the file name.
- `about`: one line shown in the `/` menu.
- `takes`: `none` (default), `topic`, `issue`, `pr` or `target`.
- `requires_label` + `otherwise`: the Issue must have this label, else command `otherwise` runs first. Both or neither.
- `branch: true`: roles work in a checkout of a new branch and the command ends in a PR.
- `steps`: 1 to 20 steps. Each step has exactly one of `role`, `discuss`, `ask`, `run`.

| Step | Keys |
|---|---|
| `role` | `role` (one role or a list), `do`, `all`, `fresh`, `include` (role: condition), `once`, `review`, `fixer` (a role or `owner-of-part`), `rounds` (1-3, default 3), `when` |
| `discuss` | `discuss` (`chosen` or a role), `do`, `rounds` |
| `ask` | `ask` (question), `options` (list of `{label, then: continue or stop}`) |
| `run` | `run` (command name), `when` |

`when` and `include` values: `ui`, `sensitive`, `new-layout`, `frontend`, `linked-issue`, `no-issue`, `security`, `screen`.

### Built-in commands

| Command | Takes | Steps and roles | What it writes | What it never does |
|---|---|---|---|---|
| `/issue` | issue | `dev` confirms the requirement, checks duplicates, creates or resumes a draft Issue with AC- lines (asks `design`, `cybersecurity` when its skill says so); ask "Review it now?"; then runs `/review-issue` | A draft GitHub Issue carrying `ai-desktop-run: {run}` | Only creates the Issue body; review is a separate step |
| `/review-issue` | issue | Fresh `qa` reviews the whole body; fixer `dev` | One review comment; on accept the app sets `ready-to-implement` and removes `draft` | Reviewer never edits the Issue |
| `/implement` | issue, requires `ready-to-implement`, otherwise `issue` | `dev` (only with no Issue) confirms a brief; `design` (when `ui`) builds components; `dev` builds with tests; `qa` reviews, fixer `dev`; `cybersecurity` (when `sensitive`) reviews, fixer `dev`; `qa` pushes and opens the PR | Commits on branch `ai-desktop/issue-N-xxxxxx` (or `brief-...`); a PR ready for review; labels `ready-to-implement` to `in-progress` | `dev` and `design` never push or open the PR; `dev` never creates an Issue; never merges |
| `/review-pr` | pr | Fresh `qa` always, `cybersecurity` when `security`, `design` when `screen`, reviewing together; fixer `dev`; ask "Run the full test once?"; `qa` (`once`) runs the full suite | One comment per reviewer; `dev`'s fixes pushed to the PR branch; draft PR marked ready; full-test result comment | Never merges; full test runs at most once per reviewed commit |
| `/brainstorm` | topic | `discuss: chosen`: models you pick discuss until all accept (up to 3 rounds); `dev` sums up | Chat messages only | Participants work in read-only checkouts; no file changes asked |
| `/my-doc` | none, `branch: true` | `design` (README.md and glossary first), `dev`, `cybersecurity`, `qa` each rewrite their documents; all four recheck their own folders; `qa` checks all folders, pushes and opens the PR | Documents only, committed on branch `ai-desktop/my-doc-xxxxxx`; a PR | No code, test or configuration changes; roles other than the last `qa` never push |
| `/pentest` | target | `cybersecurity` reports confirmed findings | One file per finding in `.pentest/`, which it first adds to the project's `.gitignore`; never an Issue, PR or commit, since it shows how to attack the app | No review or fixes; never runs on a target that is not this machine without your `yes {target}` |

The "never" column is what the step's `do` text tells the role. Only some of it is enforced in code; see Rules in code here and in [commands-run.md](commands-run.md).

### Commands screen

Settings > **Commands** (`src/renderer/commands.ts`). The list shows each command with a note: `default`, `changed`, `yours` or `cannot be used` (with the refusal under the editor). Buttons:

- **New**: a short template in the editor, not saved.
- **Copy**: the editor text with `name` set to `{name}-copy`, not saved.
- **Save**: `TeamApp.saveCommand`. Refuses text over 20,000 characters, and a new name that is already taken. A refusal shows `line N: reason`.
- **Reset to default**: only for a changed built-in; deletes your file.
- **Delete**: only for your own command; refused while another command runs it.

Leaving unsaved changes asks first (`mayLeaveCommand`).

## Rules in code

- A file outside the schema is refused with its line number -> `src/main/team/commands.ts:parseCommand`.
- `/discuss` and `/decide` cannot be command names -> `parseCommand`.
- A review step needs a `fixer`; `fixer` and `rounds` only on a review step -> `parseCommand`.
- `include` needs `fresh`; `fresh` and `include` need `review` -> `parseCommand`.
- `once` only on a single, non-review role -> `parseCommand`.
- `/pentest` must keep `takes: target` and a `cybersecurity` step -> `parseCommand`.
- No missing target, no cycle, no nesting deeper than 3 -> `chainProblem`.
- A refused file disables its command, even a built-in one -> `loadCommands`.
- A command another one runs cannot be deleted -> `removeCommand`.
- Built-in commands cannot be deleted, only reset -> `src/renderer/commands.ts:drawCommandFiles`, `removeCommand`.

## Data

- `~/.ai-desktop/commands/{name}.yaml`: your command files, folder mode 700, files mode 600, written through a `.tmp` file and rename.
- `{skillsFolder}/{name}/command.yaml`: the dev-team copy, read only by Sync.
- `CommandFile` (to the screen): `name`, `text`, `custom`, `builtin`, `refused` (`src/shared.d.ts`).

## Tests

- `test/team-commands.test.ts`: parsing, refusals, chains, loading, saving, the screen's list, skills-folder commands, `git` and `gh` calls.
- `test/team-roles.test.ts`: Sync of commands from the skills folder.
- The renderer is checked by `pnpm smoke:team`.

## Known gaps

- `/implement`'s `otherwise: issue` never runs: without the label `CommandRunner.gate` stops `/implement` and tells you to finish the draft with `/issue`. `docs/plan.md` describes `otherwise` as running first.
- `docs/plan.md` gives the branch name as `ai-desktop/{command}-{run}`; the code uses `ai-desktop/{issue-N | brief | command}-{first 6 characters of run}`.
- `rounds` defaults to the nesting limit constant `MAX_DEPTH` (3); the two meanings share one constant.
