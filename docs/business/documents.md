---
title: Documents
summary: The documents tree, the template block, document folders and the reports after a turn
owner: design
feature: documents
updated: 2026-12-23
verified: fbe2019
code: src/main/team/docs.ts, src/renderer/docs.ts
---

# Documents

## Purpose

Roles answer from short, current documents instead of reading the code each time, and the owner can browse what each role knows.

## Who

- **Owner**: browses and searches every `.md` file of the project.
- **Role**: writes only in its own documents folder and reads the others'.

## Rules

- BR-1: **▤ Documents** shows every `.md` file of the project as a tree by folder, with search; links between documents open in place.
- BR-2: Each document starts with the block `title`, `summary`, `owner`, `feature`, `updated`, `verified`, `code`; a file without `title` and `summary` is marked **no template**.
- BR-3: An open document links to the same feature's documents in the other roles' folders.
- BR-4: A role answers from the index and one document, and reads code only where `git log {verified}.. -- {code}` shows a change.
- BR-5: After a turn the app reports a document written into another role's folder, missing from an index or with a broken link. It blocks nothing and sees only the files the CLI reports.
- BR-6: Default folders: `dev` `docs/tech/`, `design` `docs/business/`; the owner can choose another with **Browse** under **Agents**.

## Flows

1. **Find a rule.** Action: owner searches a word in **▤ Documents**. Result: matching documents by title and summary; opening one shows the feature's documents of the other roles.
2. **Wrong folder.** Precondition: a role writes into another role's folder. Result: the app reports it after the turn; the file stays.

## Known gaps

- Which folder a role writes in is an instruction and a report, not something the app enforces.

## Links

- Technical (`dev`): [documents.md](../tech/documents.md)
- QA (`qa`): [documents.md](../qa/documents.md)
- Security (`cybersecurity`): [documents.md](../security/documents.md)
- Wireframe: none.
