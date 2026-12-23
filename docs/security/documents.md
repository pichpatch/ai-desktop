---
title: Documents security checklist
summary: Document reads, project path containment, metadata parsing and role ownership
owner: cybersecurity
feature: documents
updated: 2026-12-23
verified: fbe2019
code: src/main/team/docs.ts, src/main/team/app.ts, src/main/team/ipc.ts, src/main/team/store.ts, src/renderer/docs.ts
---

# Documents security checklist

## Threats

A repository may contain symlinks, malformed YAML metadata, oversized Markdown, fake owner approvals and links to local files. A document-path input could attempt to escape the chosen project.

## Requirements and controls

| Requirement | Control and status | Test case |
| --- | --- | --- |
| SEC-01 — The document reader must only return Markdown within the selected project after resolving symlinks, within the reader's size limit. | `src/main/team/docs.ts:inside` calls `realpathSync`, rejects parent paths and non-Markdown files, and applies `DOC_BYTES` (500,000); `readDocument` rejects invalid paths. | Use absolute outside path, traversal, link to an outside sentinel and oversized file. Require refusal and no sentinel disclosure. Add or extend `test/team-docs.test.ts`. |
| SEC-02 — Folder assignment must remain inside the project and exclude working directories such as .git and .AI. | `src/main/team/docs.ts:documentsFolder` checks real paths; `createFolder` validates an existing parent before creation. | Supply outside paths and linked parents. Require rejection and no outside directory created. Existing `test/team-docs.test.ts`. |
| SEC-03 — Document metadata must not expand YAML aliases or create unbounded indexed content. | `src/main/team/docs.ts:frontMatter` uses failsafe YAML and `maxAliasCount: 0`; `projectDocs` limits document count, traversal depth and file size. | Use a nested alias document, large metadata, and more than the listing limit. Require bounded results and normal rendering. Test coverage unknown. |
| SEC-04 — A role's document changes must be attributed and checked against its declared folder; only the Security section of a dev API document is assigned to cybersecurity. | `src/main/team/docs.ts:docProblems` reports foreign-folder edits, unlisted files and broken references. Partial: reporting relies on files observed from CLI events and does not enforce filesystem or section permissions. | Report an edit outside the role folder and an unlisted file; test the API exception in `test/team-docs.test.ts`. Add a review case for unauthorized changes outside the Security section. |

## Limits

Documents and metadata are untrusted input. Their `owner`, `verified` and other front matter fields are descriptive, and cannot prove approval, authorship or freshness by themselves. Renderer security is covered in [chats.md](chats.md). Unknown: full defense against concurrent filesystem changes during path resolution.
