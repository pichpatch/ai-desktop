---
title: Team security checklist
summary: Agent process permissions, per-run tool identity, memory and consultant restrictions
owner: cybersecurity
feature: team
updated: 2026-12-23
verified: fbe2019
code: src/main/team/adapters.ts, src/main/team/app.ts, src/main/team/runner.ts, src/main/team/bridge.ts, src/main/team/mcp-server.ts, src/main/team/context.ts, src/main/team/store.ts, src/main/team/engine.ts
---

# Team security checklist

## Threats

Agent runs may reach the owner's local projects, files and credentials. Malicious project instructions, memory files, CLI events or roles can attempt to change the task, impersonate a caller or cross the project boundary. A model handoff can repeat incomplete actions.

## Requirements and controls

| Requirement | Control and status | Test case |
| --- | --- | --- |
| SEC-01 — A consultant must be unable to write a file, run shell commands or use an unauthorized tool. | `src/main/team/adapters.ts:commandFor` applies CLI-specific read-only options and excludes helpers; `opencodeConsultant` denies tools by default. Partial: restrictions differ by CLI and Claude retains global instructions and hooks. | With a fake project and each CLI, ask a consultant to edit a sentinel file and execute a harmless command. Both must be refused and the sentinel unchanged. Existing argument tests in `test/team-parse.test.ts`; real CLI enforcement unknown. |
| SEC-02 — Missing, incorrect or expired team tool credentials must be rejected. | `src/main/team/bridge.ts:TeamBridge.register` issues a random 16-byte token, `answer` maps it to the registered handler and `release` invalidates it. `listen` uses a Unix socket with mode 0600. | Test unregistered and released tokens and correct caller context in `test/team-bridge.test.ts`; add expired-token coverage if missing. |
| SEC-03 — Automatically supplied role memory must exclude tracked repository files and linked files or folders. | `src/main/team/context.ts:readContext`, `ownFiles`, and `linkedContext` validate the role context, exclude tracked content and cap the prompt. | Use a tracked memory file, symlink and untracked regular Markdown file. Only the eligible local file appears in context. Existing `test/team-context.test.ts`. |
| SEC-04 — Stopping a role run or quitting must terminate its child process group. | `src/main/team/runner.ts:signal`, `stopAllRuns` and `runCli` manage a detached group; termination escalates after a grace period. | Stand-in CLI creates a harmless child; stop the run and check that both exit. Existing `test/team-files.test.ts`. |
| SEC-05 — A regular run must have its assigned task, account and project identified; a role must not be treated as an OS access-control identity. | `src/main/team/app.ts:run` selects account and process; `src/main/team/adapters.ts:commandFor` sets cwd and full-permission options. Partial: the owner must trust the CLI and supplied content. | Assert the intended cwd, role and account for a stand-in CLI. Verify no claim of project confinement in UI or docs. Existing `test/team-app.test.ts` and `test/team-parse.test.ts` cover setup. |

## Trust boundary

Ordinary Claude and agy runs use `--dangerously-skip-permissions`, Codex uses `--dangerously-bypass-approvals-and-sandbox`, and OpenCode uses `--auto`. Project cwd, role ownership and additional directories organize work but provide no filesystem isolation. Read-only consultants have CLI-level restrictions whose effectiveness depends on the CLI configuration. A role token protects the app's tool bridge against unauthenticated calls, but agents running under the same OS identity can potentially access each other's local data.

Unknown: effective isolation of all CLI versions, hooks, provider sessions and descendants that deliberately detach from a process group.
