---
title: Getting started
summary: Install AI Desktop, sign in to the CLIs, create a project and send the first message
owner: design
feature: project
updated: 2026-12-23
verified: fbe2019
code: README.md
---

# Getting started

1. Install Node 22 and pnpm, then run `pnpm install` and `pnpm start` in the app folder.
2. Open **CLIs**. Each of `claude`, `codex`, `opencode` and `agy` shows logged in, logged out, not installed or `?`. Sign in to a logged-out CLI in its terminal.
3. In **Settings**, check the skills folder (default `~/Documents/code/dev-team/skills`) and the models a new feature starts with.
4. Add a project: a name, its local folder and a short brief. A GitHub repository is recommended, and commands that open Issues or PRs need one.
5. Add a feature. It starts with `dev`, `design`, `qa` and `cybersecurity`. Before a role's first run, the app asks to create its documents folder.
6. Write in the feature chat. Start with `@qa` (or another role) to choose who answers; without a name, `design` answers first. Pick a role in the Roles list for a private chat.
7. Under **Agents**, give a role a primary agent and up to three fallbacks, so work goes on when one AI reaches its limit.

The rules behind each step are in the [business documents](../README.md).
