---
title: Skill index
summary: Install skills from public plugin sources and give one to a role
owner: design
feature: skill-index
updated: 2026-12-23
verified: fbe2019
code: src/main/team/skill-index.ts, src/renderer/catalog.ts, src/renderer/settings.ts
---

# Skill index

## Purpose

Role runs load no global skills, to stay cheap. The skill index gives a role a chosen skill from a trusted public source when it needs one, without loading all of them.

## Who

- **Owner**: installs, edits and assigns skills.
- **Role**: reads `~/.ai-desktop/skills/index.md` only when it needs something its own skill does not cover.

## Rules

- BR-1: Sources: `anthropics/skills`, `anthropics/claude-plugins-official`, `openai/plugins`. There is no rating; these sources have none.
- BR-2: **Install** downloads the skill with its whole plugin into `~/.ai-desktop/plug-in`, pinned to a commit and checked against git's hashes, with nothing executable.
- BR-3: No CLI loads an installed skill on its own; the owner gives it to a role, on one AI or on any.
- BR-4: An installed skill's text can be edited; the original is kept.
- BR-5: `{BASE}` stands for `~/.ai-desktop/plug-in`; a replace list per skill swaps other placeholders before it is sent.
- BR-6: A role gets a newly given skill in its next new session.
- BR-7: A role may run the skill's scripts with full permissions.
- BR-8: Only skills come with a plugin: its MCP servers, slash commands and hooks do not.

## Flows

1. **Give a skill.** Action: **Settings → General**, open a skill, **Install**, give it to `design`. Result: `design` sees it from its next new session.

## Known gaps

- BR-7 means an installed script runs with all permissions; the hash check proves origin, not safety.

## Links

- Technical (`dev`): [skill-index.md](../tech/skill-index.md)
- QA (`qa`): [skill-index.md](../qa/skill-index.md)
- Security (`cybersecurity`): [skill-index.md](../security/skill-index.md)
- Wireframe: none.
