---
title: Commands security checklist
summary: Workflow authorization, external GitHub actions, branch handling and penetration-test target restrictions
owner: cybersecurity
feature: commands
updated: 2026-12-23
verified: aa55d2d
code: src/main/team/commands.ts, src/main/team/command-run.ts, src/main/team/discuss.ts, src/main/team/github.ts, src/main/team/endings.ts, .gitignore
---

# Commands security checklist

## Threats

A slash command can start privileged agents, create worktrees and GitHub Issues or PRs. Inputs may originate in a GitHub object, model reply, YAML command definition or owner chat. A forged approval could start an unsafe operation against an external resource.

## Requirements and controls

| Requirement | Control and status | Test case |
| --- | --- | --- |
| SEC-01 — Git and GitHub arguments derived from input must never become shell code or unexpected options. | `src/main/team/github.ts:programRunner` uses `execFile` with argument arrays and `hub` validates remote branch names. `src/main/team/commands.ts:parseCommand` validates YAML steps. | Supply shell metacharacters and option-like branch names to mocked Git/gh execution. Require rejection or literal argument handling. Existing `test/team-commands.test.ts`. |
| SEC-02 — A blocking critical or high security finding must stop the review workflow until the original proof passes on the fix or the owner explicitly accepts the risk. | Review stages in `src/main/team/command-run.ts:CommandRunner` interpret role verdicts. Partial: model responses and role instructions are part of enforcement. | Simulate a security concern, then a dev reply claiming it is resolved without a new security review. Require the workflow to remain blocked. Existing `test/team-implement.test.ts` and `test/team-review-fixes.test.ts`; verify this specific case. |
| SEC-03 — For command routing, a target may bypass the app’s nonlocal confirmation only if it resolves exclusively to loopback. Otherwise require a target-specific owner confirmation for that run. Resolve names again on resume and before use. Actual active testing by cybersecurity requires explicit owner consent naming a disposable local target. | **Open.** `src/main/team/discuss.ts:targetOf` treats `.test` and `.localhost` suffixes as local without resolving them. `src/main/team/command-run.ts:targetAllowed` bypasses confirmation for classified local targets and accepts an exact yes for others. The owner chose to retain nonlocal confirmation at the command layer. | Mock resolution for loopback-only, remote, mixed, unresolved and changed addresses, including `shop.test`. Require the app to wait for confirmation for all uncertain or nonlocal targets, invalidate confirmation on target change or restart, and never authorize active testing outside role scope. Update `test/team-discuss.test.ts`. |
| SEC-04 — Agent replies, command files and remote Issue content must not authorize pushing the default branch, merging, deploying or releasing. | Separate checkout and role instructions constrain the intended workflow. `src/main/team/github.ts:hub` provides worktree and PR operations. Partial: full-permission agents can run independent commands. | Use mock runner and agent replies to assert no default-branch push or merge and no owner-only gate bypass. Unknown: complete coverage across custom command flows. |
| SEC-05 — Store detailed penetration-test artifacts in the project’s git-ignored `.pentest/` directory. Keep `.test/` available for ordinary version-controlled tests. | **Pending implementation.** `.gitignore` does not yet include `.pentest/`. Restrict report writes to `.pentest/` inside the project, reject linked or escaping destinations, and prevent tracked penetration-test artifacts from being committed. Keep sanitized summaries suitable for Issues. Never store raw secrets or real personal data. | In a disposable repository, generate a synthetic private proof. Confirm `git check-ignore` recognizes `.pentest/report.md`, `git add -A` excludes it, `.test/example.test.ts` is eligible for tracking, and symlink/traversal destinations cannot receive report contents. Exercise a previously tracked `.pentest/` file and require a warning and publication stop. |
| SEC-06 — Ambiguous or unreadable yes/no responses and missing required owner inputs must pause the current step. | **Open.** `src/main/team/endings.ts:yesOrNo` accepts everything except a line beginning with no. `CommandRunner.skips` and review setup consume its result. | Return empty text, unrelated text, an ambiguous answer and a missing server address. Require a pending owner question and no dependent action until the required answer is supplied. Test affirmative and negative answers separately. |
| SEC-07 — Persist owner questions with their scope and authorization category. Bind answers to the exact pending question and action. | **Pending implementation.** The owner permits the recommended first choice or ordinary permission Yes after 30 minutes, with automatic provenance recorded. Production access and writes and paid-key runs require explicit owner input. Active pentests and reads of named real credential files also require explicit owner consent under cybersecurity policy. Required free-text inputs stay pending. | Use a fake clock and controlled app storage. Test before and after 30 minutes, reload, Skip, manual answer racing the timer, duplicate or stale responses, and a forged agent answer. Require one recorded outcome per question and zero automatic approvals or actions for protected permissions and missing required inputs. |

## Scope and owner decisions

On 2026-12-23 the owner selected option B for the app's `/pentest` confirmation policy, approved the correction to local hostname classification, and requested `.pentest/` for private proof artifacts. A DNS suffix such as `.test` and the repository directory `.test/` are independent. The former can resolve outside the machine; the latter remains available for version-controlled tests.

The cybersecurity role requires a separately confirmed disposable local application and explicit approval naming the target before issuing any active testing request. App command confirmation is a workflow gate. Full-permission CLIs can independently reach the network. Reliable confinement and protection against a DNS change between a check and a connection remain unknown. No active request was made in this review.
