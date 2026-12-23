---
title: Owner questions
summary: Every question to the owner shows as a card (choices, Yes/No or free text) in the app, stays until answered, skipped or auto-answered after 30 minutes
owner: design
feature: owner-questions
updated: 2026-12-23
verified: fbe2019
code: src/main/team/endings.ts, src/main/team/engine.ts, src/main/team/command-run.ts, src/renderer/team.ts
---

# Owner questions

Status: **layout approved by the owner on 2026-12-23**; built in this app (no GitHub Issue, owner 2026-12-23). Not built yet.

## Purpose

Today a role's questions sit inside a long reply ("Decisions for you", "Waiting for you") and the owner answers them in free text: "1. agree 2. B 3. …". The owner has to find the questions, number the answers by hand, and an unanswered question scrolls away. The outcome wanted: every question is a card with clear choices, answered with one click, and it stays in sight until the owner answers or skips it.

## Who

- **Owner**: answers by picking a choice, writing **Other**, or pressing **Skip**.
- **Role**: asks with a `Question:` block at the end of its final reply; never asks in prose only.

## Rules

- BR-1: A role writes each question for the owner as a block at the end of its final reply. There are three kinds:
  - **Choice:** `Question: …`, then `A: …`, `B: …`, optionally `C: …`, one line each, then `Recommended: A` with a short reason. The recommended choice is always `A`, listed first.
  - **Permission:** `Permission: …` saying exactly what will be done. Shown as **Yes** / **No** only.
  - **Open:** `Ask: …` for a fact only the owner knows, such as which server to deploy to. Shown as a text field only.
  At most 4 blocks per reply.
- BR-2: The app adds **Other** (free text) and **Skip** to a choice question, and **Skip** to the others; a role never writes them.
- BR-3: A question stays open until the owner answers or skips it, or BR-4 answers it: across turns, other messages, a switch of feature and a restart.
- BR-4: With no answer after 30 minutes, the app picks `A` on a choice question and **Yes** on a permission, and marks it "chosen automatically after 30 min". The card shows the time left.
- BR-5: Never answered automatically: an open question; a permission to read or write production; a permission to run with a pay-as-you-go key. These stay open until the owner answers.
- BR-6: Each unanswered question shows as a card above the composer of the chat it was asked in, and as a count on the feature in the left panel and on the role in the Roles list.
- BR-7: Answering sends one line to the asking role in the same place (thread, private chat or command), such as `Answer to "…": B`. Skip sends `Skipped: "…"`; the role must not act on that decision, and a command waiting on the question stops.
- BR-8: A role that asks again on the same subject replaces its own open card; it does not stack a second one.
- BR-9: A command `ask` step (such as **Run full test** / **Skip full test**) uses the same card.
- BR-10: A free-text message from the owner does not close a card; only an answer, Other, Skip or BR-4 does.
- BR-11: The same rules (BR-1, BR-4, BR-5) are in every role's skill and each command's run file in dev-team, so a role asks the same way in a plain CLI session, where the owner answers by typing.

## Flows

1. **Answer.** Precondition: `dev` ends its reply with a `Question:` block. Action: owner clicks **B**. Result: the card closes, `dev` is called with the answer, the counts go down by one.
2. **Other.** Action: owner clicks **Other**, types text, presses Enter. Result: as Answer, with the text.
3. **Skip.** Action: owner clicks **Skip**. Result: the card closes; the role is told it was skipped; a command waiting on it stops.
4. **No answer.** Precondition: a choice card open for 30 minutes. Result: the app picks `A`, the card becomes "A chosen automatically after 30 min", the role is called. A production or paid-key permission, or an open question, stays open instead.
5. **Several open.** Precondition: three cards open in a chat. Result: the cards stack with the oldest first, as `1 of 3`; the owner can answer them in any order.
6. **Restart.** Precondition: an open card, the app quits. Result: after the restart the card is still there.

## Known gaps

- Unknown: whether the 30 minutes keep running while the app is closed; proposed: they count from when the question was asked, and on restart an overdue one is answered at once.
- A role that writes a question in prose only gets no card; the app cannot tell. The skill rule is the control.

## Links

- Wireframe: [ui-system/owner-questions.html](ui-system/owner-questions.html)
- Technical, QA, security: not written yet.
