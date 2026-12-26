---
title: Business documents
summary: Every feature of AI Desktop, what it is and where the user finds it
owner: design
feature: project
updated: 2026-12-26
verified: fbe2019
---

# Business documents

AI Desktop is a macOS app that runs the official `claude`, `codex`, `opencode` and `agy` CLIs as a team of roles (`dev`, `design`, `qa`, `cybersecurity`). When one AI reaches its limit, another one picks up the same work from files.

## Features

| Feature | What it is | Where the user finds it | Document |
| --- | --- | --- | --- |
| `team` | Projects, features, roles with a primary agent and fallbacks, memory in `.AI/{role}/`, handoff after a limit, your own roles | Left panel (projects, features), right panel (Roles, **Agents**) | [team.md](team.md) |
| `chats` | Feature chat, project chat, private chat with one role, threads, reactions, `@role` routing | Center of the Team view | [chats.md](chats.md) |
| `documents` | The project's `.md` files as a tree with search, the template block, document reports after a turn | **▤ Documents** under a project | [documents.md](documents.md) |
| `commands` | `/issue`, `/review-issue`, `/implement`, `/review-pr`, `/brainstorm`, `/my-doc`, `/pentest` and your own | Type `/` in a chat; **Commands** screen | [commands.md](commands.md) |
| `owner-questions` | Proposed: every question to the owner as choices A, B, C and Other, kept until answered or skipped | Card above the composer; count on the feature and the role | [owner-questions.md](owner-questions.md) |
| `skill-index` | Install skills from public plugin sources and give them to a role | **Settings → General** | [skill-index.md](skill-index.md) |
| `tutorial` | The user's guide, inside the app: seven task cards, each with a tour that points at the real controls and changes nothing | **? Tutorial** in the left panel; **Show me how** in an empty chat | [tutorial.md](tutorial.md) |
| `clis-and-accounts` | Login status, usage, the terminal, API keys, default models, skills folder, Sync | CLIs view, header, **Settings** | [clis-and-accounts.md](clis-and-accounts.md) |

## Other files

- [glossary.md](glossary.md): the words used in the app and their names in code (role, feature, agent, fallback, handoff, compact, topic).
- [ui-system/README.md](ui-system/README.md): colours, components and design decisions.

The plan and research behind the product are in [../plan.md](../plan.md), [../sessions.md](../sessions.md) and [../research.md](../research.md). Technical documents are `dev`'s, in [../tech/](../tech/).
