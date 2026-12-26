---
title: Notes and agreed exceptions
summary: Preferences of the owner and exceptions to the dev-team conventions that hold in this repository
owner: dev
feature: project
updated: 2026-12-26
verified: fbe2019
---

# Notes and agreed exceptions

## Repository conventions that win over the team defaults

- **pnpm, not yarn.** The repository has `pnpm-lock.yaml` and `pnpm-workspace.yaml`; every script runs with `pnpm`. The dev-team default (`yarn`) does not apply here.
- **No `share/lib/external/` folder.** External libraries (`yaml`, `node-pty`, `@xterm/*`, `mermaid`) are imported where the main process uses them, and the renderer loads xterm from `vendor/` scripts in `src/renderer/index.html` (copied by `scripts/copy-assets.mjs`). Do not move them only to match the convention.
- **Plain TypeScript, no UI framework.** The renderer is hand-written DOM code in `src/renderer/*.ts` with `src/renderer/style.css`; there is no React, Tailwind, Storybook or Atomic Design. The frontend conventions about those do not apply until the owner decides otherwise.
- **No backend, no database, no sign-in.** The app is a desktop program; its state is YAML and Markdown files under `~/.ai-desktop/`. The backend, session cookie and local test user rules do not apply.
- **`.js` files under `scripts/`.** `.mjs` and `.cjs` scripts are run directly by `node` or `electron` before or without a TypeScript build.

## Owner preferences

- The user's guide is the tutorial inside the app, not a written manual. A change a user can see updates its card and steps in the same commit ([tutorial.md](tutorial.md)).
- Work is edited on the local `main` checkout and left uncommitted; a branch is created only when the owner asks for a commit, and it reaches `main` through a PR the owner merges.
- `pnpm smoke` and `pnpm smoke:team` use no model or quota. `scripts/real-handoff.cjs` uses the owner's real subscriptions: ask before running it.

## Where other documents are

- [../plan.md](../plan.md): the plan, scope and build order.
- [../sessions.md](../sessions.md): sessions, questions between roles and compaction, as designed.
- [../research.md](../research.md): provider terms and the step-0 spike results.

These three are project documents from before the role folders existed. No role owns them yet.
