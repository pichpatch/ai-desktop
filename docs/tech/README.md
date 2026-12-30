---
title: Technical documents
summary: Index of dev's technical documents for AI Desktop, one line per file with the words to search for
owner: dev
feature: project
updated: 2026-12-26
verified: fbe2019
---

# Technical documents

Start with [project.md](project.md), then the document of the feature you need. Check a document is current with `git log --oneline {verified}.. -- {code}`.

- [project.md](project.md) — architecture: Electron main, preload and window, IPC, where data lives in `~/.ai-desktop/`, every source file in one line; search words: main.ts, ipc.ts, preload, shared.d.ts, TeamApp, store.ts, project.yaml, session folder, AI_DESKTOP_HOME
- [chats.md](chats.md) — how messages reach roles: feature, project and private chats, threads, the `@` chain and its limits, the queue, fallback models, reactions, reply endings; search words: Engine, turns, mentions, not related, team_react, Result: waiting for user, Verdict, Needs owner, team.ts, markdown.ts
- [chats-prompt.md](chats-prompt.md) — what a role is sent each call, new versus resumed session; search words: prompt.ts, New since your last turn, conversation cap, documents section, handoff record
- [clis-and-accounts.md](clis-and-accounts.md) — the four CLIs: finding them, run arguments, streaming, resume, primary agent and fallbacks, tokens, usage and limits, terminal, API keys; search words: adapters, runCli, runner, Availability, MAX_MODELS, Meter, R:/W:, usage.yaml, childEnv, safeStorage, opencode usage key, claude, codex, opencode, agy
- [team-memory.md](team-memory.md) — a role's `.AI/{role}/*.md` memory, compaction, Compact all, Refresh skill, 60% rule, 55-minute idle timer; search words: context.ts, compaction.ts, idle.ts, cold session, /compact
- [chats-questions.md](chats-questions.md) — questions between roles: the team MCP tools, the socket bridge, topics from question to outcome; search words: team_ask, team_done, team_outcome, team_react, mcp-server, bridge, topics, Topic N, /decide
- [look-back.md](look-back.md) — finding what was said earlier in any chat of the project; search words: team_search, team_read, LookBack, LOOK_BACK, old messages
- [commands.md](commands.md) — command files, where they load from, load checks, Sync, the seven built-in commands, the Commands screen; search words: command.yaml, DEFAULTS, /issue, /review-issue, /implement, /review-pr, /brainstorm, /my-doc, /pentest
- [commands-run.md](commands-run.md) — how a command runs: steps, review rounds, discussions, questions to the owner, branches, PRs, git and gh; search words: CommandRunner, command-run.ts, consult, discuss, github.ts, endings, ai-desktop/issue-N branch, pentest target
- [skill-index.md](skill-index.md) — built-in and own roles, building a role's skill file, Sync, sub-agents, the skill index and installing official skills safely; search words: roles.ts, skills.ts, sub-agents, skill-index, catalog, plug-in, {BASE}, replace list, .edited.md, settings.ts
- [documents.md](documents.md) — each role's documents folder per project, the template block, reports after a turn, the Documents tree; search words: docs.ts, DOC_TEMPLATE, frontMatter, templateProblems, no template, index check, broken link, renderer docs.ts
- [tutorial.md](tutorial.md) — the Tutorial page and its tours: the content table, the pure rules, the shell, the control names; search words: tutorial-core.ts, tutorial.ts, TOURS, runTour, placeBox, data-tutorial-target, tutorialHooks, Show me, Try it
- [web.md](web.md) — the team in a browser: the server inside the app, the login checks, what a page may ask for, live changes; search words: WebServer, WebSwitch, OWNER_CALLS, Cloudflare Access, web.yaml, 4780, localhost, X-Key, onWeb
- [note.md](note.md) — owner preferences and where this repository differs from the dev-team conventions; search words: pnpm, yarn, conventions, exceptions, plan.md, sessions.md, research.md
- [infra/README.md](infra/README.md) — index of runbooks: build, run and test; search words: infra, runbook
