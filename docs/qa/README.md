---
title: QA documents
summary: Acceptance criteria, test cases, golden path and agreed QA exceptions for AI Desktop
owner: qa
feature: project
updated: 2026-12-23
verified: fbe2019
---

# QA documents

Independent tests and reviews of AI Desktop: an Electron macOS app that drives `claude`, `codex`, `opencode` and `agy` as four roles (`dev`, `design`, `qa`, `cybersecurity`). Acceptance criteria below follow the business rules in [../business/README.md](../business/README.md). AC numbers are local to each feature document.

| File | What a reader finds there |
| --- | --- |
| [team.md](team.md) | `team` AC-01–AC-10: projects, features, primary agent and fallbacks, `.AI/{role}/` memory, `Compact`, parallel roles, custom roles — `engine.ts`, `context.ts`, `compaction.ts`, `idle.ts`, `roles.ts`, `store.ts` |
| [chats.md](chats.md) | `chats` AC-01–AC-09: feature, project and private chats, `@role` routing, threads, reactions, `@role:` chains, Interrupt, markdown and tokens — `mentions.ts`, `prompt.ts`, `engine.ts`, `team.ts`, `markdown.ts` |
| [documents.md](documents.md) | `documents` AC-01–AC-06: documents tree, template block, index and link reports, default folders, `Browse` — `docs.ts`, `src/renderer/docs.ts` |
| [commands.md](commands.md) | `commands` AC-01–AC-09: `/issue`, `/review-issue`, `/implement`, `/review-pr`, `/brainstorm`, `/my-doc`, `/pentest`, step bar and Commands screen — `commands.ts`, `command-run.ts`, `discuss.ts`, `github.ts`, `src/renderer/commands.ts` |
| [skill-index.md](skill-index.md) | `skill-index` AC-01–AC-07: skill sources, pinned install, edit and `{BASE}`, assigning to a role, scripts — `skill-index.ts`, `catalog.ts`, `src/renderer/catalog.ts` |
| [clis-and-accounts.md](clis-and-accounts.md) | `clis-and-accounts` AC-01–AC-07: CLI status, usage header, terminal, Keychain accounts, default models, `Sync` — `clis.ts`, `status.ts`, `usage.ts`, `terminal.ts`, `accounts.ts`, `settings.ts` |
| [smoke.md](smoke.md) | Golden path from launch to a finished team run, plus `pnpm test`, `pnpm smoke`, `pnpm smoke:team` and `real-handoff.cjs` |
| [note.md](note.md) | Agreed QA exceptions: `pnpm`, no Playwright or test database here, no local test users, dirty-tree rule, skill drift |

Plan, research and session decisions are in [../plan.md](../plan.md), [../research.md](../research.md) and [../sessions.md](../sessions.md). Technical documents belong to `dev` in [../tech/](../tech/), business documents to `design` in [../business/](../business/).
