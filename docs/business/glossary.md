---
title: Glossary
summary: Each word AI Desktop uses, what it means and its name in code
owner: design
feature: project
updated: 2026-12-23
verified: fbe2019
---

# Glossary

| Word | Meaning | In code |
| --- | --- | --- |
| project | A local folder the team works in, with a name and a brief | `{project}/project.yaml` in `~/.ai-desktop/` |
| feature | One piece of work in a project, with its own chat and role sessions (shown as a session folder) | `{project}/{session}/` |
| role | One team member: `dev`, `design`, `qa`, `cybersecurity`, or your own | `src/main/team/roles.ts` |
| agent | One AI model on one CLI that a role runs on (CLI, model, effort) | `config.yaml` `roles.{role}[]` |
| primary agent / fallback | The first agent of a role's list, and up to three that follow it when it is not available or fails | `config.yaml` |
| handoff | The move to the next agent after a limit or failure; the new one gets a progress record, not a note from the old one | `src/main/team/engine.ts` |
| skill | A role's instructions, in two parts: **Skill** and **Documents** | `~/.ai-desktop/skills/{role}.md` |
| memory | A role's own notes, `.AI/{role}/*.md` in the project, read at the start of each new session | `src/main/team/context.ts` |
| compact | Have a role rewrite its memory, then start a new session from it | `context.ts` |
| project chat / feature chat | The chat every role reads, for the whole project or for one feature | `conversation.yaml` |
| private chat | A chat with one role only, per feature | |
| thread | The answers under one owner message | |
| topic | A question one role asks another through `team_ask` | `team_ask`, `team_done`, `team_outcome` |
| command | A file of steps and roles, started with `/name` | `src/main/team/commands.ts`, `command-run.ts` |
| sub-agent | A helper a role can hand work to, with its own model | **Settings** role page |
| skill index | Skills from public plugins, installed for roles to read | `src/main/team/skill-index.ts` |
| sync | Compare the app's copy of roles and commands with the skills folder and take the ticked ones | **Settings** |
| `[api]` | A model on a pay-per-use API key, not a subscription | Settings accounts |
