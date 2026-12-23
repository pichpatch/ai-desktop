---
title: Team
summary: Projects, features, roles, their agents and fallbacks, memory and handoff after a limit
owner: design
feature: team
updated: 2026-12-23
verified: fbe2019
code: src/main/team/engine.ts, src/main/team/roles.ts, src/main/team/context.ts, src/main/team/store.ts, src/main/team/skills.ts
---

# Team

## Purpose

One developer uses several AI subscriptions. When one AI reaches its limit, work stops and the next AI has to be told everything again. The team keeps going: each role has a list of agents, and the next one picks up the same work from files, without a handoff note.

## Who

- **Owner** (the one user): creates projects and features, talks to any role, chooses each role's agents, approves merges, pushes to the default branch and anything paid.
- **Role** (`dev`, `design`, `qa`, `cybersecurity`, or your own): works with all CLI permissions in the project folder; never merges, deploys or pushes to the default branch (enforced only by its skill).

## Rules

- BR-1: A project has a name, a fixed local folder and an editable brief; git is recommended, not required.
- BR-2: A new feature starts with the four roles and the default models from **Settings**.
- BR-3: A role has one primary agent and up to three fallbacks, from `claude`, `codex`, `opencode-go` or Claude through OpenCode.
- BR-4: A call starts with the primary and moves to the next agent when one is not available or fails; with none left the app waits for the owner.
- BR-5: An agent that is not available stays so until its reset time, 15 minutes, or **Try again**.
- BR-6: Each role keeps its memory in `.AI/{role}/*.md`; a new session reads the role's skill, then those files.
- BR-7: **Compact** (or **Compact all**) has the role rewrite its memory and start again from it; a typed `/compact` goes to the CLI as it is.
- BR-8: One role runs one call at a time; different roles may run at the same time in the same folder.
- BR-9: Each role has a documents folder per project; the app asks to create it before the role's first run there.
- BR-10: Your own roles can be added and renamed; their documents folder stays, their `.AI` memory follows the name.
- BR-11: **Refresh skill** clears a role's session and starts a new one from its skill, memory and the conversation.

## Flows

1. **Handoff.** Precondition: `dev` runs on Claude with a Codex fallback. Action: Claude reports a limit. Result: the role switches to Codex, which gets the progress record (files touched, commands, last message, `git status` and `git diff`) and finishes the task.
2. **No agent left.** Precondition: every agent of a role is not available. Action: a message goes to it. Result: the role turns gray and the app waits for the owner; other roles keep working.
3. **Compact.** Precondition: a role has a long session. Action: owner presses **Compact**. Result: the role rewrites `.AI/{role}/` and the next call starts a new session from it.

## Known gaps

- Two roles that edit the same file at the same time can overwrite each other (README, Team).
- No limit message has been seen from a real CLI, so limit detection is best effort (plan.md section 4).
- Unknown: whether the owner wants per-feature isolation (worktrees) for parallel roles outside commands.

## Links

- Technical (`dev`): [team-memory.md](../tech/team-memory.md)
- QA (`qa`): [team.md](../qa/team.md)
- Security (`cybersecurity`): [team.md](../security/team.md)
- Wireframe: none.
