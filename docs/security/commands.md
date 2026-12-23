---
title: Commands security checklist
summary: Workflow authorization, external GitHub actions, branch handling and penetration-test target restrictions
owner: cybersecurity
feature: commands
updated: 2026-12-23
verified: fbe2019
code: src/main/team/commands.ts, src/main/team/command-run.ts, src/main/team/discuss.ts, src/main/team/github.ts, src/main/team/endings.ts
---

# Commands security checklist

## Threats

A slash command can start privileged agents, create worktrees and GitHub Issues or PRs. Inputs may originate in a GitHub object, model reply, YAML command definition or owner chat. A forged approval could start an unsafe operation against an external resource.

## Requirements and controls

| Requirement | Control and status | Test case |
| --- | --- | --- |
| SEC-01 — Git and GitHub arguments derived from input must never become shell code or unexpected options. | `src/main/team/github.ts:programRunner` uses `execFile` with argument arrays and `hub` validates remote branch names. `src/main/team/commands.ts:parseCommand` validates YAML steps. | Supply shell metacharacters and option-like branch names to mocked Git/gh execution. Require rejection or literal argument handling. Existing `test/team-commands.test.ts`. |
| SEC-02 — A blocking critical or high security finding must stop the review workflow until the original proof passes on the fix or the owner explicitly accepts the risk. | Review stages in `src/main/team/command-run.ts:CommandRunner` interpret role verdicts. Partial: model responses and role instructions are part of enforcement. | Simulate a security concern, then a dev reply claiming it is resolved without a new security review. Require the workflow to remain blocked. Existing `test/team-implement.test.ts` and `test/team-review-fixes.test.ts`; verify this specific case. |
| SEC-03 — An active pentest must require explicit owner consent naming the exact target, even for loopback. Only a disposable local application may be tested. External, shared and production targets are refused. | **Gap.** `src/main/team/discuss.ts:targetOf` classifies literal loopback names plus .localhost and .test suffixes as local. `src/main/team/command-run.ts:targetAllowed` allows any classified local target automatically and allows other targets after an exact yes. This differs from the cybersecurity role policy and does not establish actual target ownership. | Fake CLI harness: /pentest localhost must wait before starting any agent; after exact consent a disposable local scope may proceed. A nonlocal hostname or address must remain refused even after consent. A .test hostname must require resolution/ownership validation. Update `test/team-discuss.test.ts`, which currently expects the more permissive policy. |
| SEC-04 — Agent replies, command files and remote Issue content must not authorize pushing the default branch, merging, deploying or releasing. | Separate checkout and role instructions constrain the intended workflow. `src/main/team/github.ts:hub` provides worktree and PR operations. Partial: full-permission agents can run independent commands. | Use mock runner and agent replies to assert no default-branch push or merge and no owner-only gate bypass. Unknown: complete coverage across custom command flows. |

## Open policy gap

SEC-03 is a code-confirmed difference between the command's allowed scope and the current role rules. No request was sent to a target and actual exploitation is unproven. The app should require target-specific consent for every run and refuse external/shared targets. The command runner should record verified loopback scope and consent for that run, provide it to the agent, and invalidate it on restart or scope change. The owner must establish that the application is disposable and owned before authorization.

Unknown: robust enforcement of the local-only boundary by a full-permission CLI. Current routing is insufficient to establish network confinement.
