---
title: QA notes and agreed exceptions
summary: Conventions, tooling exceptions and open QA constraints for AI Desktop
owner: qa
feature: project
updated: 2026-12-23
verified: fbe2019
---

# QA notes and agreed exceptions

- **Package manager:** `pnpm`, not `yarn`. The repository's `package.json` and `pnpm-lock.yaml` win over `conventions.md` on scripts and binaries; `pnpm test`, `pnpm smoke`, `pnpm smoke:team` are the check commands.
- **No Playwright, no test database, no local test users.** AI Desktop is an Electron desktop app with no server or sign-in database; it uses the owner's CLI subscriptions. There are no `user@test.example` / `staff@test.example` / `admin@test.example` accounts here. UI checks use Electron `BrowserWindow.webContents` in `scripts/smoke-team.cjs` and `scripts/smoke-main.cjs` with stand-in CLIs and a temporary `AI_DESKTOP_HOME`, so no subscription, quota or real project is used. That takes the place of Playwright for this project.
- **Full suite consent:** `pnpm test` and the smoke commands are a full test suite; they need one explicit yes from the owner per run. Otherwise run only the tests of the change and related existing tests, and record command, commit and counts.
- **Dirty working tree:** at `fbe2019` (2026-12-23) the working tree has uncommitted edits by `dev` to `README.md`, `docs/plan.md`, `src/main/team/{app,command-run,commands,docs,skill-index}.ts`, `src/renderer/{docs,index.html,settings}.ts`, `src/shared.d.ts` and `test/team-*.test.ts`. Per QA rule 1, that is `blocked` for any verdict on that code: QA does not commit or discard it. The QA documents were written against the committed head and the agreed business documents in `../business/`, and do not claim those uncommitted changes are verified.
- **AC numbering:** `AC-01`, `AC-02`, … are local to each feature document in this folder; `docs/business/{feature}.md` supplies the `BR-` rules they prove. Numbers are never reused within a document.
- **Skill drift:** the app's cached `qa` **Documents** part (`~/.ai-desktop/roles/qa.docs.md`, 2026-12-22) is shorter and older than `dev-team/skills/qa/docs.md` (2026-12-23). The role skill built by the app (`~/.ai-desktop/skills/qa.md`) therefore omits the newer index, length, `path:symbol`, `Unknown:` and document-answer rules. Resolved by **Sync** from the skills folder, which replaces only the ticked roles.
- **Documents folder:** `docs/qa/` is this role's folder, derived from `defaultFolder` in `src/main/team/docs.ts` reading the `otherwise use \`docs/qa/\`` line of `docs.md`. `.AI/qa/context.md` is working memory, git-ignored, and no document links into it.
