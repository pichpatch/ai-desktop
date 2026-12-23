---
title: Skill index security checklist
summary: Skill and plugin download integrity, install paths and privileged instruction trust
owner: cybersecurity
feature: skill-index
updated: 2026-12-23
verified: aa55d2d
code: src/main/team/catalog.ts, src/main/team/skill-index.ts, src/main/team/skills.ts, src/main/team/app.ts, src/renderer/catalog.ts
---

# Skill index security checklist

## Threats

A compromised upstream repository, modified skill text or untrusted helper script can induce a full-permission role to access sensitive files or execute commands. An unsafe path or incomplete download could overwrite local files.

## Requirements and controls

| Requirement | Control and status | Test case |
| --- | --- | --- |
| SEC-01 — Download a skill from its listed commit and reject a file when its blob hash differs. | `src/main/team/catalog.ts:Catalog` obtains the repository tree at a commit and checks each downloaded blob using `gitHash` before writing. | Mock a changed blob and confirm installation stops and no invalid skill becomes active. Existing `test/team-catalog.test.ts`. |
| SEC-02 — Reject unsafe path components, repository symlinks and special file entries. Download files without executable permission. | `src/main/team/catalog.ts:safe` rejects dot segments and unsafe names; `Catalog` lists regular Git blobs and `fetchFolder` writes into a private temporary directory with mode 0600. | Mock traversal paths, symlinks, bad hashes and executable blob mode. Verify no write outside installation directory or executable files created. Existing `test/team-catalog.test.ts`; verify path coverage. |
| SEC-03 — Installation alone must not execute the downloaded code or activate it for a role. Activation must be tied to the intended role and AI. | `src/main/team/catalog.ts:Catalog.install`, `apply` and `section` separate download, selection and prompt inclusion. | Install a skill with a helper script and a unique instruction. Verify no invocation and no instruction in a role prompt until explicitly applied. Existing catalog tests. |
| SEC-04 — A failed or partial download must not expose a half-installed plugin to a role. | `src/main/team/catalog.ts:Catalog.fetchFolder` stages file writes, renames the completed folder and cleans its temporary directory. | Fail a mocked download halfway through and verify the old skill is usable and no new incomplete install is listed. Existing catalog tests; crash/rename failure recovery unknown. |
| SEC-05 — Install the exact skill and associated plugin content that the owner reviewed. If its commit changes, stop before any download or install and request a new review. | **Open.** `src/renderer/catalog.ts` omits the reviewed commit from `team.installSkill`. `Catalog.install` accepts an optional commit and may refresh plugin metadata after the initial comparison. | Mock a changed listing before install and a change during plugin metadata refresh. Require no stale-consent install, no activated content, and a fresh review before installing the changed commit. |

## Trust boundary

A Git hash verifies consistency with a repository's listed commit. It does not certify that the upstream maintainer or skill is trustworthy. Enabling a skill can append arbitrary instructions to a privileged role, and its scripts can be invoked by the role with owner-level permissions. Inspect the pinned content and dependencies before authorizing it. See [team.md](team.md) for agent execution privileges.

Unknown: upstream compromise detection, signed release verification and enforcement of plugin script restrictions after activation.
