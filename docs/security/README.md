---
title: Security documents
summary: Security requirements, trust boundaries, controls and known gaps for each AI Desktop feature
owner: cybersecurity
feature: project
updated: 2026-12-23
verified: fbe2019
---

# Security documents

Read [note.md](note.md) for the application threat model and the policies that apply across features. The feature names follow the [business index](../business/README.md).

| Feature | Security checklist and search terms |
| --- | --- |
| `team` | [team.md](team.md) — agent permissions, consultant, process environment, memory, handoff, `TeamBridge`, role isolation. |
| `chats` | [chats.md](chats.md) — private chat, prompt injection, renderer, HTML preview, IPC, topics. |
| `documents` | [documents.md](documents.md) — traversal, symlinks, Markdown, front matter, ownership, `readDocument`. |
| `commands` | [commands.md](commands.md) — GitHub changes, worktrees, review gates, pentest scope, `targetAllowed`. |
| `skill-index` | [skill-index.md](skill-index.md) — plugin provenance, Git blob hashes, integrity, installation, prompt trust. |
| `clis-and-accounts` | [clis-and-accounts.md](clis-and-accounts.md) — API keys, Keychain, usage, CLI credentials, terminal, redaction. |

- [note.md](note.md) — threat model, privacy, dependency rules, review process and accepted risks.
- [role-skill.md](role-skill.md) — comparison of the active cybersecurity skill with the dev-team reference.

The checklists use feature-scoped requirement IDs. A control described as present is supported by source inspection, and a listed test is a test to run or add as indicated. No test execution or penetration-test authorization is implied.
