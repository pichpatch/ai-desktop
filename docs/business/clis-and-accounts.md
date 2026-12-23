---
title: CLIs and accounts
summary: Login status, usage, the terminal, API keys, default models, the skills folder and Sync
owner: design
feature: clis-and-accounts
updated: 2026-12-23
verified: fbe2019
code: src/main/clis.ts, src/main/status.ts, src/main/usage.ts, src/main/terminal.ts, src/main/env.ts, src/renderer/renderer.ts, src/renderer/settings.ts
---

# CLIs and accounts

## Purpose

The owner sees at a glance which AI can work and how much is left, signs in without leaving the app, and controls which models and role texts the team uses.

## Who

- **Owner** only. The app never reads, copies or stores a subscription token.

## Rules

- BR-1: The CLIs view shows each CLI's login status, remaining usage and one terminal to sign in or use it by hand; the terminal is never recorded.
- BR-2: The header shows each AI's lowest remaining share; hover or focus shows each window and its reset time.
- BR-3: OpenCode Go usage needs a key added with **Add usage key**, kept encrypted with the macOS Keychain, sent only to OpenCode's usage address, removed with **Forget key**.
- BR-4: Named API keys in **Settings** are kept encrypted; a model on one is paid per use and shows `[api]`. None has been tried with a real key.
- BR-5: **Settings** sets the models a new feature starts with and the skills folder (default `~/Documents/code/dev-team/skills`).
- BR-6: The app keeps its own copy of each role (**Skill** and **Documents**) and command; **Sync** shows which differ from the skills folder and replaces only the ticked ones.
- BR-7: Agents run with all permissions, so encryption protects from casual reading, not from an agent.

## Flows

1. **Sign in.** Precondition: a CLI shows logged out. Action: open its terminal and sign in. Result: status turns logged in.
2. **Sync a role.** Precondition: the dev-team skill changed. Action: **Sync**, tick the role. Result: the app's copy is replaced; the role uses it from its next new session.

## Known gaps

- The app's copy of a role stays as it was until the owner syncs, so it can be older than the skills folder: on 2026-12-23 the app's `design` **Documents** part was older than `dev-team/skills/design/docs.md`.

## Links

- Technical (`dev`): [clis-and-accounts.md](../tech/clis-and-accounts.md)
- QA (`qa`): [clis-and-accounts.md](../qa/clis-and-accounts.md)
- Security (`cybersecurity`): [clis-and-accounts.md](../security/clis-and-accounts.md)
- Wireframe: none.
