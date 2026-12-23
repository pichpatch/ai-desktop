---
title: Commands
summary: Workflow commands that run several roles in order, and the Commands screen
owner: design
feature: commands
updated: 2026-12-23
verified: fbe2019
code: src/main/team/commands.ts, src/main/team/command-run.ts, src/main/team/discuss.ts, src/main/team/github.ts, src/renderer/commands.ts
---

# Commands

## Purpose

Repeatable work (write an Issue, review it, build it, review a PR, refresh the documents, test security) runs the same way every time, with the right roles in the right order, and stops for the owner where a decision is needed.

## Who

- **Owner**: starts a command with its own message, answers its questions, edits command files, pushes when a CLI rule stops a role from pushing, merges.
- **Roles**: run the steps they are named in. `qa` pushes a new branch and opens its PR ready for review.

## Rules

- BR-1: Only the owner's own message starts a command.
- BR-2: Built-in commands: `/issue`, `/review-issue`, `/implement`, `/review-pr`, `/brainstorm`, `/my-doc`, `/pentest`. Full rules are in [Issue #2](https://github.com/pichpatch/ai-desktop/issues/2).
- BR-3: A command is a readable file that the **Commands** screen edits, copies, adds, resets and deletes; your files live in `~/.ai-desktop/commands/`.
- BR-4: `/implement` and `/my-doc` work on their own branch in a separate checkout; nothing merges.
- BR-5: `/my-doc` runs `design` first, since feature names come from its index, then `dev`, `cybersecurity` and `qa`; `qa` opens the PR. It changes no code.
- BR-6: A review needs fresh verdicts for each new head; three rounds is the limit.
- BR-7: `/pentest` starts at once only on this machine's own names; any other target needs a typed yes naming it, again after a restart.
- BR-8: A command waits for the owner at a question, a `Needs owner:` line, 60 agent runs, the round limit or no model available, and notifies when the app is not in front.
- BR-9: GitHub commands need a git project with a GitHub remote and a signed-in `gh`.

## Flows

1. **Build an Issue.** Precondition: an Issue labelled `ready-to-implement`. Action: `/implement #N`. Result: `design` builds components if a screen changes, `dev` builds, `qa` tests and reviews, `cybersecurity` reviews sensitive work, `qa` opens the PR ready for review.
2. **Refresh documents.** Action: `/my-doc` (or `/my-doc payment` for one feature). Result: each role rewrites its own documents on a branch; `qa` opens one PR.
3. **Push blocked.** Precondition: the owner's Claude Code rule `ask: git push`. Result: `/implement` waits for the owner to push the branch.

## Known gaps

- Unknown: how the owner wants a command to behave when another role edits the same working folder at the same time.

## Links

- Technical (`dev`): [commands.md](../tech/commands.md), [commands-run.md](../tech/commands-run.md)
- QA (`qa`): [commands.md](../qa/commands.md)
- Security (`cybersecurity`): [commands.md](../security/commands.md)
- Wireframe: none.
