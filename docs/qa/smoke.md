---
title: Golden path and smoke test
summary: The one journey that shows what AI Desktop is for, and how to run the automated checks
owner: qa
feature: project
updated: 2026-12-23
verified: fbe2019
code: scripts/smoke.mjs, scripts/smoke-main.cjs, scripts/smoke-team.cjs, scripts/real-handoff.cjs, package.json
---

# Golden path and smoke test

## Golden path

The one journey that shows what the app is for: one AI hits a limit and the next AI finishes the same task from files, without the owner repeating anything.

1. Start the app (`pnpm start`) with the skills folder set to `~/Documents/code/dev-team/skills`, and sign in to Claude and Codex in the **CLIs** terminal if their status is not `logged-in`.
2. Create a project pointing at a disposable local git folder, then keep **Feature 1** with the four roles and default models (`dev` on Claude, with Codex as a fallback).
3. Send one message asking `dev` to create two small files so a local test passes.
4. While Claude is on its first call, a limit is reached (faked in `scripts/real-handoff.cjs` right after the first file is written).
5. `dev` moves to Codex, which receives the progress record (files touched, commands, last message, `git status` and `git diff`), writes the second file and finishes.
6. `node test.mjs` in the project folder prints `PASS`; the chat shows the handoff; nothing was pushed, merged or deployed.

`scripts/real-handoff.cjs` drives this path with stand-in arguments for the limit only. It uses real subscriptions and runs agents with all permissions in a temporary folder that is **not a sandbox**:

```bash
pnpm build && pnpm exec electron scripts/real-handoff.cjs <your dev-team skills folder>
```

It writes `report.json` and `chat.png` to a private temporary folder and exits non-zero if the fake limit was not hit, `dev` did not move to Codex, Claude did not run first, or `node test.mjs` failed.

## Smoke test

`pnpm smoke` launches the built app as Finder does (through LaunchServices with a short `PATH`), checks the four CLI statuses, opens the Claude terminal, presses an arrow key, stops it, then quits with a terminal open and checks that nothing is left running. It signs in to nothing and sends no prompt. Screenshots can show your account name and go to a private temporary folder the command prints.

```bash
pnpm smoke
```

`pnpm smoke:team` drives the built Team view with stand-in CLIs, a temporary app home and a minimal skills folder: no model, quota or real project is used. It checks the header usage and focus detail, `@` suggestions, `@role:` chains, threads and 👀 reactions, links opening in the browser, Interrupt, parallel roles, private chats and thread links, project chat and Documents tree, Agents (primary, fallbacks, Compact, documents folder), commands and the Commands screen, accounts and default models, Sync, sub-agents, the Skill index (skeleton, 25-row window, search, install, edit, `{BASE}`, replace list, uninstall), features (Fork, Rename, Delete), side panels and Settings. It saves screenshots and writes `{ failed, errors, screenshots }` to a temporary folder, exiting non-zero on any failure or console error.

```bash
pnpm smoke:team
```

Unit tests (Vitest, 32 files under `test/`, no real CLI or subscription):

```bash
pnpm test
```

## Status of this document

Written from `scripts/smoke.mjs`, `scripts/smoke-team.cjs` and `scripts/real-handoff.cjs` at `fbe2019`; none of the three commands was run in this documentation pass, so no result is claimed here. Run status for each test case in the feature documents is `not run` unless recorded there. A full test suite run needs the owner's yes.
