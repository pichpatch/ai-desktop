---
title: Documents acceptance criteria and test cases
summary: Acceptance criteria for the documents tree, template block, link reports and folders
owner: qa
feature: documents
updated: 2026-12-23
verified: fbe2019
code: src/main/team/docs.ts, src/renderer/docs.ts, src/main/team/app.ts
---

# Documents

Business rules: [../business/documents.md](../business/documents.md). AC numbers are local to this document.

## Acceptance criteria

| AC | BR | Given | When | Then |
| --- | --- | --- | --- | --- |
| AC-01 | BR-1 | A project with `.md` files in folders | Owner opens **▤ Documents**, searches a word, clicks a link between documents | Every `.md` file appears as a tree by folder with its title and summary; search matches title, summary, path, `feature` and `code`; links open in place; non-templated files show **no template** |
| AC-02 | BR-2 | A document with and one without `title` and `summary` | App reads the project's documents | Templated files show the block fields `title`, `summary`, `owner`, `feature`, `updated`, `verified`, `code`; the untemplated one is marked **no template** |
| AC-03 | BR-3 | Two roles wrote documents with the same `feature` | Owner opens one of them | The open document links to the same feature's documents in the other roles' folders |
| AC-04 | BR-4 | A role has an index and template blocks | Role answers a question about the product | It reads the index, then one named document, and reads code only where `git log --oneline {verified}.. -- {code}` shows a change |
| AC-05 | BR-5 | A role writes into another role's folder, omits an index entry, or leaves a broken link | Role's turn ends with those files reported by the CLI | App reports each problem (up to five plus a count), blocks nothing, and says nothing of files outside every role's folder |
| AC-06 | BR-6 | A role has no documents folder in a project | Owner presses **Browse** under **Agents** and chooses a folder | Default offered is `docs/qa/` for `qa` and `docs/tech/` for `dev`; chosen folder must be inside the project, not `.AI/` or `.git/`, and no symlink may lead outside |

## Test cases

Run status: **not run** in this documentation pass (at `fbe2019`; no test results claimed).

| ID | Steps | Expected | Automated test / smoke |
| --- | --- | --- | --- |
| TC-01 | Write `README.md` and `docs/plan.md` with template blocks and a link between them; open **▤ Documents** and click the link | Tree shows both titles and summaries; clicking opens `docs/plan.md` in place with its path in the head | `scripts/smoke-team.cjs` "the documents are a tree", "a link opens the other document" |
| TC-02 | Call `docProblems` with a listed document in `role`'s own folder and a file outside every folder | Empty result | `test/team-docs.test.ts` "says nothing of a listed document in the role's own folder, or of files outside every folder" |
| TC-03 | Call `docProblems` for `dev` with a file in `docs/qa/`, unlisted and with a broken link | Three lines: wrong folder, not listed in an index, links to a missing target | `test/team-docs.test.ts` "reports another role's folder, an unlisted file and a broken link" |
| TC-04 | Share `docs/tech/infra` between `dev` and `ops`; let `cybersecurity` write in `docs/tech/apis/` | Deepest folder owns the file; `cybersecurity` allowed in `apis/` only, refused in `docs/tech/login.md` | `test/team-docs.test.ts` "gives a file to the deepest folder that holds it", "lets cybersecurity write in an API document of dev's, and nowhere else there" |
| TC-05 | Call `defaultFolder`, `createFolder` and `documentsFolder` with `..`, `.AI/`, `.git/`, project root and a symlink out | `docs/qa/` offered for `qa`; only a real folder inside the project and outside working folders is accepted; nothing is made outside | `test/team-docs.test.ts` "offers the default the role's documents name…", "takes only a folder inside the project that is not for working files" |
| TC-06 | In **Agents**, click **Browse** for a role and pick `docs/` | `Documents: docs/` and no error | `scripts/smoke-team.cjs` "Browse picks the documents folder" |

## Known gap at `fbe2019`

AC-01's `feature`/`code` search, the head's `verified` / **Same feature** links (AC-03) and the expanded template block (AC-02) are in `dev`'s uncommitted working-tree changes to `src/main/team/docs.ts` and `src/renderer/docs.ts`, not in `fbe2019`. They are **blocked** until committed and tested. `docProblems` (AC-05) and `defaultFolder` (AC-06) are in `fbe2019`.

## Regression risk

`src/main/team/docs.ts` is used by `app.ts` on every role turn and by `engine.ts` for document reports; `src/renderer/docs.ts` is reached from the project panel and from document links inside chat.
