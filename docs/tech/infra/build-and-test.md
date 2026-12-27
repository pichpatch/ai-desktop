---
title: Build and test
summary: Runbook to install, build, run and test AI Desktop, what each script does, and which checks spend real quota
owner: dev
feature: project
updated: 2026-12-26
verified: fbe2019
code: package.json, electron-builder.yml, src/main/process.ts, test/stand-in.ts, pnpm-workspace.yaml, pnpm-lock.yaml, tsconfig.json, tsconfig.renderer.json, scripts/copy-assets.mjs, scripts/fix-node-pty.mjs, scripts/smoke.mjs, scripts/smoke-main.cjs, scripts/smoke-team.cjs, scripts/real-handoff.cjs, test/command-harness.ts, test/fake-clock.ts, spikes/run_spikes.py, spikes/run_resume_spikes.py, spikes/codex_rate_limits.py
---

# Build and test

## Purpose

How to get AI Desktop running from a clean checkout, and how to check it. It also says which checks are free and which spend your subscription quota or give agents full access to a folder.

## Depends on

- macOS or Windows. Node 22 (README) and pnpm. On Windows also Git, whose shell runs the stand-in programs of the tests.
- The architecture: [../project.md](../project.md).
- For `pnpm start` to do team work: the CLIs (`claude`, `codex`, `opencode`, `agy`) on your login-shell `PATH`, and a dev-team skills folder ([../skill-index.md](../skill-index.md)).
- `python3` for `spikes/`.

## Where the code is

| Part | `path:symbol` |
| --- | --- |
| Scripts and pinned dependencies | `package.json` |
| Build policy for dependencies | `pnpm-workspace.yaml:allowBuilds` |
| Main and preload compile | `tsconfig.json` |
| Window scripts compile | `tsconfig.renderer.json` |
| Page and vendor files copy | `scripts/copy-assets.mjs` |
| Windows installer | `electron-builder.yml` |
| Starting and ending programs on each system | `src/main/process.ts` |
| Stand-in programs for tests | `test/stand-in.ts` |
| node-pty fix after install | `scripts/fix-node-pty.mjs` |
| CLIs smoke test | `scripts/smoke.mjs`, `scripts/smoke-main.cjs` |
| Team smoke test | `scripts/smoke-team.cjs` |
| Real model handoff check | `scripts/real-handoff.cjs` |
| Command test harness | `test/command-harness.ts:harness` |
| Hand-moved clock | `test/fake-clock.ts:FakeClock` |

## How it works

### 1. Install

```bash
pnpm install
```

- Installs the exact versions in `pnpm-lock.yaml`.
- `pnpm-workspace.yaml` sets `allowBuilds: node-pty: false`: node-pty's own build script does not run. Its prebuilt macOS and Windows binaries are used. `electron-winstaller`, which comes with electron-builder, is blocked too and not used.
- `postinstall` runs `scripts/fix-node-pty.mjs`. It sets mode `755` on `node-pty/prebuilds/darwin-{arm64,x64}/spawn-helper`. node-pty 1.1.0 ships it without the execute bit, so every terminal would fail with `posix_spawnp failed`.
- Unknown: whether pnpm runs Electron's own `install.js` under this policy. In this checkout `node_modules/electron/dist` is present.

### 2. Build

```bash
pnpm build
```

Three steps, in order:

1. `tsc -p tsconfig.json`: `src/main`, `src/preload`, `src/shared.d.ts` -> `dist/main`, `dist/preload`. `module: nodenext`, CommonJS (package `type` is `commonjs`), `target: es2023`, `strict`.
2. `tsc -p tsconfig.renderer.json`: `src/renderer` + `src/shared.d.ts` -> `dist/renderer/*.js`. `module: preserve`, `lib: es2023, dom`. The files have no imports; they run as plain scripts.
3. `node scripts/copy-assets.mjs`: copies `index.html` and `style.css` to `dist/renderer/`, and into `dist/renderer/vendor/`: `xterm.js`, `xterm.css`, `addon-fit.js`, `mermaid.min.js`.

Output (`dist/`, git-ignored):

```
dist/main/main.js            entry ("main" in package.json)
dist/main/*.js, dist/main/team/*.js   (incl. mcp-server.js, run by the CLIs)
dist/preload/preload.js
dist/renderer/index.html, style.css, *.js, vendor/
```

Both configs use `types: []` and `skipLibCheck`. There is no bundler; `pnpm start` runs the app from `dist/` with the `electron` dev dependency.

`pnpm dist:win` builds, then runs electron-builder (`electron-builder.yml`): an unsigned one-click NSIS installer for x64 in `release/` (git-ignored), and the unpacked app in `release/win-unpacked/`. `@xterm/*` and `mermaid` are dev dependencies because the build copies them into `dist/renderer/vendor/`.

### 3. Run

```bash
pnpm start          # pnpm build && electron .
```

- Uses your real `~/.ai-desktop/`. Set `AI_DESKTOP_HOME=/some/folder` to use another app folder.
- There is no Reload menu and no dev tools. Change code, then quit and `pnpm start` again.

### 4. Unit tests

```bash
pnpm test                          # vitest run, every test/*.test.ts
pnpm exec vitest run test/team-roles.test.ts   # one file
```

- No `vitest.config.*`: vitest defaults find `test/*.test.ts`. They import `src/` TypeScript directly; no build needed.
- No real CLI, model, GitHub or network is used. Tests write to temporary folders and remove them.
- `test/command-harness.ts:harness` builds a `Store`, an `Engine` and a `CommandRunner` in a temp folder with a fake CLI (`Behave`: answer per `RunSpec`, or `"hang"`) and a fake `Hub` for GitHub. Helpers: `say`, `reviewing`, `judging`, `agreeable`, `type` (start a command), `press` (a step bar button).
- `test/fake-clock.ts:FakeClock` implements `Clock` from `src/main/team/idle.ts`; tests move time by hand and its timers fire.

Test files by area:

| Area | Files |
| --- | --- |
| Window, CLIs, usage | `main`, `status`, `terminal`, `usage`, `opencode-usage` |
| Engine and chat | `team-engine`, `team-channels`, `team-parse`, `team-sessions`, `team-topics`, `team-discuss`, `team-review-fixes` |
| CLIs and runs | `team-agy`, `team-bridge`, `team-meter`, `team-accounts` |
| Memory and compaction | `team-context`, `team-compaction`, `team-idle` |
| Commands | `team-commands`, `team-command-run`, `team-implement` |
| Roles, skills, docs | `team-roles`, `team-sub-agents`, `team-skill-index`, `team-catalog`, `team-docs` |
| App and files | `team-app`, `team-files` |

### 5. Smoke tests (built app, real Electron)

Both build first and both are free of model quota.

```bash
pnpm smoke [output folder]
```

- `scripts/smoke.mjs` opens Electron's `.app` through `/usr/bin/open -n -W` with only `HOME` and `USER`, as Finder would (short `PATH`). On Windows it starts Electron directly. Timeout 120 s.
- Inside, `scripts/smoke-main.cjs` sets `AI_DESKTOP_HOME` to `<out>/app-home`, loads `dist/main/main.js`, and drives the page: four status rows, usage shown only when signed in, no Node in the page, opens the real `claude` terminal, presses one arrow key, Stop, reopens, quits.
- It runs your real `claude` CLI and its status checks, but sends no prompt and signs in to nothing.
- After quit, `smoke.mjs` checks no `claude` child is still running. Exit code 1 on any failure.
- Output: `result.json`, `status.png`, `terminal.png` in a private temp folder (`0700`). The screenshots can show your account name.

```bash
pnpm smoke:team [output folder]
```

- `electron scripts/smoke-team.cjs`. Everything is under a temp folder: `app-home`, `user-data`, a stand-in skills folder and project.
- Stand-ins replace: Keychain encryption, `allStatuses`, `Catalog.fetch` (no GitHub), `TeamApp.agyModels`, `TeamApp.ready`, `TeamApp.run` (scripted replies), dialogs, `shell.openExternal`.
- Drives the Team view: project, roles, `@qa` chain, links, commands, settings, panels. Prints JSON with `calls`, `failed`, `errors`, `screenshots`; exit 1 on any failure or console error.

### 6. Checks that spend real quota

Run these only on purpose. Agents run with all permissions in a temp folder that is **not** a sandbox.

| Check | Run | Spends |
| --- | --- | --- |
| Real handoff | `pnpm build && pnpm exec electron scripts/real-handoff.cjs <dev-team skills folder> [out]` | Claude and Codex subscription quota |
| CLI spikes | `python3 -I spikes/run_spikes.py <cli> <empty folder>` | Quota of that CLI (Claude 4 runs, others 2) |
| Resume spike | `python3 -I spikes/run_resume_spikes.py <cli> <empty folder>` | Quota of that CLI |
| Codex limits | `python3 -I spikes/codex_rate_limits.py` | None: reads usage, sends no prompt |

- `scripts/real-handoff.cjs`: makes a git project with `README.md` and `test.mjs`, sends one message to `dev`, fakes a limit on the first Claude run, and expects `dev` to finish on Codex with `node test.mjs` passing. Writes `report.json` and `chat.png`. Waits up to 15 minutes.
- `spikes/`: Python scripts from Step 0 that tried each CLI's run and resume behaviour before the app was built. Not part of the build or tests.

### Troubleshooting

- Terminal fails with `posix_spawnp failed`: run `node scripts/fix-node-pty.mjs`.
- Blank window after a code change: `pnpm build` again; `dist/` is not rebuilt on its own.
- A CLI shows "not installed" while your shell has it: the app reads `PATH` from an interactive login shell (`src/main/env.ts:searchPath`). On Windows it reads the saved `PATH` of the machine and the user, so an install is found without a restart: press **Check again**.

## Data

- Writes only `dist/` on build. `pnpm start` uses `~/.ai-desktop/` ([../project.md](../project.md)).
- Smoke and handoff scripts write under the output folder or a `mkdtemp` folder in `$TMPDIR`; they never touch `~/.ai-desktop/`.

## Dependencies (pinned, no ranges)

| Package | Version | Used for |
| --- | --- | --- |
| `@xterm/xterm` | 6.0.0 | Terminal in the page (vendor copy) |
| `@xterm/addon-fit` | 0.11.0 | Terminal sizing (vendor copy) |
| `mermaid` | 13.0.0 | Diagrams in messages (`mermaid.min.js` only) |
| `node-pty` | 1.1.0 | PTY for the CLI terminal |
| `yaml` | 2.9.1 | All app YAML files |
| `electron` (dev) | 45.6.1 | Runtime |
| `typescript` (dev) | 7.0.2 | `tsc` |
| `vitest` (dev) | 5.1.2 | Unit tests |

## Tests

This page describes the test setup itself. `pnpm smoke` covers `src/main/main.ts` and the terminal; `pnpm smoke:team` covers the window scripts and `src/main/team/ipc.ts`.

## Known gaps

- No `engines` field and no `packageManager` field in `package.json`: Node 22 and pnpm are stated only in README.
- No lint step and no CI config in the repository.
- No packaged `.app`: on macOS the app only runs through `pnpm start`.
- The Windows installer is not signed and has the default Electron icon.
- On Windows, tests of file modes, of file links (without developer mode) and of file names Windows refuses are skipped.
- On Windows, `taskkill` ends the process tree of a CLI; small tools of Git's shell can be outside it.
- README says the real handoff uses OpenCode Go too; the script only checks `dev:claude` then `dev:codex`. Unknown: whether other roles also run on OpenCode during it.
