---
title: Skill index acceptance criteria and test cases
summary: Acceptance criteria for installing, editing, replacing and assigning public skills
owner: qa
feature: skill-index
updated: 2026-12-23
verified: fbe2019
code: src/main/team/skill-index.ts, src/main/team/catalog.ts, src/renderer/catalog.ts, src/renderer/settings.ts
---

# Skill index

Business rules: [../business/skill-index.md](../business/skill-index.md). AC numbers are local to this document.

## Acceptance criteria

| AC | BR | Given | When | Then |
| --- | --- | --- | --- | --- |
| AC-01 | BR-1 | Settings → General open | Skill index loads | Skills of `anthropics/skills`, `anthropics/claude-plugins-official` and `openai/plugins` are listed with description and status; a skeleton shows while they load; no rating is shown |
| AC-02 | BR-2 | A skill in one of those sources | Owner clicks **Install** | Whole plugin is downloaded into `~/.ai-desktop/plug-in`, pinned to a commit, checked against git's hashes, ordinary files only (none executable); a mismatched file installs nothing; GitHub refusal keeps the old list |
| AC-03 | BR-3 | An installed skill | Owner opens its detail | No CLI loads it on its own; owner chooses one AI or any AI and the ticked roles, which show as role · AI tags |
| AC-04 | BR-4 | An installed skill whose text the owner edits | Owner saves and later restores it | Original is kept, **Your own version** is shown, and sending a too-long edited skill names the owner's text |
| AC-05 | BR-5 | A skill with `{BASE}` and other placeholders | Owner edits its replace list and applies | `{BASE}` becomes `~/.ai-desktop/plug-in`, replacements are applied in order before it is sent, and placeholders from the skill's Markdown files are suggested |
| AC-06 | BR-6 | A role given or stripped of a skill | Role's next new session starts | Skill is sent in that session; existing sessions of that role end when a skill is given to it or taken away |
| AC-07 | BR-7, BR-8 | An installed plugin with MCP servers, slash commands, hooks or scripts | Skill is assigned to a role | Only skills come with the plugin; the app warns of files a role could run, and the role may run a skill's scripts with full permissions |

## Test cases

Run status: **not run** in this documentation pass (at `fbe2019`; no test results claimed).

| ID | Steps | Expected | Automated test / smoke |
| --- | --- | --- | --- |
| TC-01 | Open Settings → General → Skills with stand-in repositories of 41 skills | Skeleton first, then 25 rows; scrolling to the end draws all 41 while search stays at the top; **Made for** and status filters narrow the list | `scripts/smoke-team.cjs` "a skeleton shows while the list is read", "only 25 rows are drawn at first", "scrolling to the end draws the rest", "the Made for filter narrows the list", "the status filter shows only installed skills" |
| TC-02 | Index personal and enabled plugin skills; vary a folder name and refresh | One safe line per group; unsafe folder names skipped; unchanged files left alone and removed groups dropped | `test/team-skill-index.test.ts` "lists personal and enabled plugin skills as one safe line each", "SEC-1.1 skips a skill whose folder name could break its line", "leaves unchanged files alone and removes a group that is gone" |
| TC-03 | Install a skill from a two-file plugin; try a mismatched hash; uninstall; install for another skill of the same plugin | Whole plugin downloaded, nothing executable; mismatch installs nothing; last uninstall removes plugin; an existing owner's edit is left alone | `test/team-catalog.test.ts` "installs ordinary files only, none executable, and uninstalls them", "installs nothing when a file is not the one the list names", "downloads the whole plugin beside a skill of one, and removes it with the last", "leaves a skill you have as it is when its plugin is downloaded for another" |
| TC-04 | Install `pdf`, edit its text to add `{BASE}/notes`, apply to `qa` and `dev` on `claude`, sort by Status, then uninstall | **Your own version** saved; both roles tagged `qa · claude` and `dev · claude`; sorting changes `aria-sort`; Uninstall removes it from Installed | `scripts/smoke-team.cjs` "after Install the roles are offered with the text", "the text can be edited and saved", "each ticked role shows as a tag", "the table sorts by status", "an uninstalled skill leaves the Installed list" |
| TC-05 | Send a skill with a replace list and `{BASE}`; ask for suggestions; save a replacement | Replacements applied in order then `{BASE}`; `CLAUDE_SKILL_DIR` suggested; saved replacement shows `{BASE}/anthropic/skills/pdf` | `test/team-catalog.test.ts` "applies your replace list in order, then {BASE}", "suggests the placeholders of a skill's Markdown files"; `scripts/smoke-team.cjs` "a replacement is added and saved" |
| TC-06 | Give a skill to `qa` and `dev`, then take it away; check running sessions and next new session | Given skill appears in next new session; existing sessions end on assignment or removal | `test/team-roles.test.ts` "ends a role's sessions when a skill is given to it or taken away", "takes a skill deleted outside the app from its roles when the index is next read" |

## Regression risk

`src/main/team/skill-index.ts` and `catalog.ts` write the index that every new role session reads; an unsafe line or bad install affects all four roles and `Sync` from the skills folder.
