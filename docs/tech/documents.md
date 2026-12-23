---
title: Documents
summary: Each role's documents folder per project, the document template, reports after a turn, and the Documents tree
owner: dev
feature: documents
updated: 2026-12-23
verified: fbe2019
code: src/main/team/docs.ts, src/main/team/app.ts, src/main/team/store.ts, src/main/team/engine.ts, src/main/team/ipc.ts, src/renderer/docs.ts, src/renderer/markdown.ts
---

# Documents

Business rules: [../business/documents.md](../business/documents.md) (owner: design).

## Purpose

Each role keeps its documents in its own folder inside the project. The app asks for that folder before the role's first run, tells every role where all folders are and what template to use, and after a turn reports document problems.
**▤ Documents** shows every markdown file of the project as a searchable tree and opens links in place.

## Depends on

- [skill-index.md](skill-index.md): the role's Documents part, which may name a default folder.
- [chats.md](chats.md): the engine runs the role, collects the files it wrote and posts the report as a notice.
- [commands.md](commands.md): `/my-doc` has roles rewrite their documents to this template.
- [clis-and-accounts.md](clis-and-accounts.md): which CLI tool events report a written file.
- `~/.ai-desktop/{project}/project.yaml` (`docs`).

## Where the code is

| Part | Code |
|---|---|
| Check a chosen folder | `src/main/team/docs.ts:documentsFolder` |
| Default folder name | `src/main/team/docs.ts:defaultFolder` |
| Make the folder | `src/main/team/docs.ts:createFolder` |
| Ask before first run | `src/main/team/app.ts:TeamApp.needDocuments`, `src/main/team/ipc.ts` (`askCreate`), `src/main/team/engine.ts:Engine.step` |
| Browse button | `src/main/team/app.ts:TeamApp.browseDocs`, `src/main/team/app.ts:TeamApp.setDocsFolder` |
| Saved folders | `src/main/team/store.ts:Store.docsFolders`, `src/main/team/store.ts:Store.setDocsFolder` |
| What a role is told | `src/main/team/app.ts:TeamApp.documentsSection`, `src/main/team/docs.ts:DOC_TEMPLATE` |
| Reports after a turn | `src/main/team/docs.ts:docProblems`, `src/main/team/docs.ts:templateProblems`, called in `src/main/team/engine.ts:Engine.call` |
| List and read documents | `src/main/team/docs.ts:projectDocs`, `src/main/team/docs.ts:readDocument` |
| Documents page | `src/renderer/docs.ts:openDocs`, `src/renderer/docs.ts:drawDocTree`, `src/renderer/docs.ts:showDoc` |

## How it works

**Getting a folder.** Before a role's call runs (`Engine.step`), the app calls `needDocuments`, unless the call is only a look. If the project has no folder for the role, it offers `defaultFolder`: the path in the role's Documents text after ``otherwise use `…` ``, else `docs/{role}`. A macOS dialog offers **Create {folder}/**, **Choose another…** or **Cancel**. Create calls `createFolder`; Choose opens a folder picker at the project folder. Cancel, or a refused folder, blocks the call with a reason and a Retry. The dialog is behind a lock, so only one is open at a time. **Browse…** under a role's Agents panel changes the folder later.

**What a role is told.** `documentsSection` adds `## Documents in this project` to the role file: its own folder, the other roles' folders, and `DOC_TEMPLATE`. A resumed session is given it again with its request. The template asks every markdown document to start with a block of `title`, `summary`, `owner`, `feature`, `updated`, `verified`, `code`, then a `# Title`, to be listed in its folder's `README.md`, and to answer questions from the index and one document, reading code only where `git log {verified}.. -- {code}` shows a change.

**Reports after a turn.** When a run ends with a reply, the engine checks the files the CLI reported writing (`progress.files`, from write-tool events; shell writes are not seen). It posts one notice, `{role}'s documents: …`, and blocks nothing. `docProblems` looks only at `.md` and `.html` files that exist and lie inside some role's folder:
- written into another role's folder (the deepest folder that holds the file decides the owners; roles may share one). `cybersecurity` may write `.md` files under `/apis/` in `dev`'s folder;
- not named by a `README.md` or `index.md` in its folder or one above it, up to the role folder. The role folder's own top index and files under `/log/` are exempt; a sub-folder's `README.md` counts as listed when an index above names the folder;
- a relative Markdown link whose target does not exist (links with a scheme or starting with `/` are skipped; `#anchor` is ignored).
`templateProblems` adds any written `.md` inside the project without `title` and `summary` in its front matter, skipping dot folders and `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `SKILL.md`. Each list is cut to 5 lines plus `and N more`.

**Listing.** `projectDocs` walks the open project for `.md` files: depth up to 8, at most 2,000 files, skipping dot entries and `node_modules`, `dist`, `build`, `out`, `vendor`, `target`, `coverage`. Each file must resolve (links followed) to a file inside the project of at most 500,000 bytes. Front matter is parsed as YAML with the failsafe schema and no aliases; only string values are kept (300 characters, `code` 6,000). The title falls back to the first `# ` heading, then the file name. `templated` is true when `title` and `summary` are both set.

**The Documents page.** **▤ Documents** under a project opens its project chat and then the page. `drawDocTree` builds nested `<details>` per folder; within a folder the `README.md` comes first, then by path. Search matches title, summary, path, feature and code paths. A file without the template shows the badge **no template**. `showDoc` reads the file again, shows path, owner, feature, updated and `checked at {verified}`, the summary, a **Same feature** row (other documents with the same `feature`, labelled `owner: title`, which links across roles' folders) and the `code` list. The front matter is hidden from the body. A link in the rendered body whose resolved path is a listed document becomes a button that opens it in place. On open, the previous document is shown again if it is the same project, else `README.md`, else the first file. Refresh reads the list again.

```mermaid
sequenceDiagram
  participant E as Engine.step
  participant A as TeamApp.needDocuments
  participant U as You
  E->>A: role has no folder?
  A->>U: Create docs/role/ | Choose | Cancel
  U-->>A: answer
  A-->>E: "" or reason (call blocked)
  E->>E: run role, collect written files
  E->>E: docProblems + templateProblems -> notice
```

## Rules in code

- A documents folder must be inside the project after following links, not the project itself, not under `.git` or `.ai` -> `docs.ts:documentsFolder`.
- A folder to create may not pass through a link that leads outside the project; this is checked before anything is made -> `docs.ts:createFolder`.
- A default folder named in the Documents text may not contain `..` -> `docs.ts:defaultFolder`.
- A saved folder is used only when it is a relative path without `..` -> `store.ts:Store.docsFolders`.
- Only a known project and role can get a folder -> `app.ts:TeamApp.setDocsFolder`.
- A role that is only looking is not asked for a folder -> `engine.ts:Engine.step`.
- Reports never block a turn -> `engine.ts:Engine.call`.
- The window can read only a `.md` file inside the project, at most 500,000 bytes, links followed -> `docs.ts:readDocument`.
- Front matter cannot expand aliases and only strings are kept -> `docs.ts:frontMatter`.

## Data

- `~/.ai-desktop/{project}/project.yaml`: `docs: {role: "path/inside/project"}`. Renaming your role moves its entry; removing it deletes the entry. Project files are never moved.
- Reads: project `.md` files; writes: only the folders it creates.
- Template block of a document:
  ```yaml
  title: Short name
  summary: One line
  owner: role
  feature: kebab-case or project
  updated: YYYY-MM-DD
  verified: short commit
  code: path/one.ts, path/two.ts
  ```
- `DocFile` (`src/shared.d.ts`): `path`, `title`, `summary`, `owner`, `updated`, `feature`, `verified`, `code[]`, `templated`.

## Tests

- `test/team-docs.test.ts`: `documentsFolder`, `defaultFolder`, `createFolder`, `docProblems`, `projectDocs`, `readDocument`, `templateProblems`.
- `test/team-roles.test.ts`: saving folders, rename and remove moving them.
- `test/team-channels.test.ts`: documents with the project chat.
- `src/renderer/docs.ts` and the dialogs: `pnpm smoke:team` and by hand only.

## Known gaps

- Which folder a role writes in is an instruction and a report only; nothing stops a write (README says so too).
- Only files from CLI write-tool events are checked; files written by shell commands are not reported.
- `docProblems` accepts `README.md` or `index.md` as an index, but `DOC_TEMPLATE` tells roles to list files in `README.md` only.
- The index check is a substring match on the relative path, so a mention in plain text counts as listed.
- `templateProblems` checks any written `.md` in the project, also files outside every role's folder, while `docProblems` ignores those.
- The tree reads `.md` only; `docProblems` also checks `.html` files, which the page never shows.
- In-place links rely on `src/renderer/markdown.ts` rendering a non-web link as a `span` whose `title` is the target. If that changes, links stop opening in place without any error. The ` (target)` text beside the link stays.
