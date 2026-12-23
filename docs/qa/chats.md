---
title: Chats acceptance criteria and test cases
summary: Acceptance criteria for feature, project and private chats, @ routing, threads, reactions and token counts
owner: qa
feature: chats
updated: 2026-12-23
verified: fbe2019
code: src/main/team/mentions.ts, src/main/team/prompt.ts, src/main/team/engine.ts, src/renderer/team.ts, src/renderer/markdown.ts
---

# Chats

Business rules: [../business/chats.md](../business/chats.md). AC numbers are local to this document.

## Acceptance criteria

| AC | BR | Given | When | Then |
| --- | --- | --- | --- | --- |
| AC-01 | BR-1 | A project with a feature and four roles | Owner sends in the feature chat, then opens **project chat** | Every role reads both chats; project chat is one per project and cannot be deleted |
| AC-02 | BR-2, BR-3 | Feature chat with suggestions open | Owner types `@`, chooses a role, or sends a message with no `@` | `@` suggests the four roles in a virtualized list, Arrow/Enter and Tab complete; unnamed message calls every role, `dev` or the clearly owning role answers, the others react with 👀 or reply `not related` |
| AC-03 | BR-4 | Owner's message in feature chat, then **Reply in thread** | Roles answer, owner replies in the thread | Answers appear in a thread under the owner's message; the thread reply goes only to the roles in the thread |
| AC-04 | BR-5 | Owner picks a role in the Roles list | Owner sends in that private chat, then clicks a thread link or **Show all roles** | Only that role reads the private chat; it links to the feature and project threads that role replied in; the feature chat is not shown there |
| AC-05 | BR-6 | A role's final reply ends with `@role: request` | App reads the final reply | Requested role runs, then the asker runs again with the answer, both logged; at most 3 levels deep and 10 runs per owner message, then the app waits for the owner |
| AC-06 | BR-7 | A role is busy | Owner sends it another message | Message queues with **Interrupt**; pressing Interrupt stops the running call, keeps its file changes and runs the waiting message next with the unfinished record |
| AC-07 | BR-8 | A chat message | Owner reacts, or types `:eyes:` | 👀 👍 ✅ ❤️ 🎉 🤔 can be added and removed; shortcodes show as emoji |
| AC-08 | BR-9 | Message with markdown, mermaid, YAML, JSON, HTML or a web address | Chat renders it; owner clicks an address | Code and diagrams render as text or requested preview with no script; the address opens in the browser, link is blue and the app stays on its page |
| AC-09 | BR-10 | A role replies | Chat shows the reply and role totals | `R:` / `W:` show tokens read and written per reply and per role in the feature |

## Test cases

Run status: **not run** in this documentation pass (at `fbe2019`; no test results claimed).

| ID | Steps | Expected | Automated test / smoke |
| --- | --- | --- | --- |
| TC-01 | Send a message with no `@`; then start with `@design @q` and complete with Tab | Unnamed: one thread answer, others leave 👀; named: only named roles answer; unknown `@` runs nothing | `test/team-channels.test.ts` "sends a message to every role…", "makes a named role answer…"; `test/team-engine.test.ts` "AC-01 sends a message with no @ to dev…", "AC-01 sends @role to that role and runs nothing for an unknown one"; `scripts/smoke-team.cjs` "@ suggests the roles", "a second role is completed" |
| TC-02 | Reply in a thread; then open a role's private chat and send there | Thread reply calls only thread roles; private message is absent from other roles' chats and from the feature chat | `test/team-channels.test.ts` "sends a thread reply to the roles in the thread only", "keeps a private chat from the other roles"; `scripts/smoke-team.cjs` "the feature's chat is not in qa's private chat", "qa's private chat takes a message" |
| TC-03 | Add then remove a reaction; send `:eyes:` | Reaction toggles; shortcode renders as emoji | `test/team-channels.test.ts` "puts your reaction on a message and takes it off"; `scripts/smoke-team.cjs` "a role that only looked leaves its eyes" |
| TC-04 | Have a role end with `@qa: <b>add</b> a button`; then exceed 10 runs and 3 levels | Asked role answers, asker resumes with answer, HTML stays text; limits stop and ask the owner | `test/team-engine.test.ts` "AC-02 runs the asked role, then the asker again with the answer…", "IT-01 AC-02 stops at 10 runs for one message…", "AC-02 never goes past 3 levels"; `scripts/smoke-team.cjs` "dev, qa and dev again answer", "agent text stays text" |
| TC-05 | Send `@design first`, then `@design no, second` while it works, press **Interrupt** | **1 waiting for design** and Interrupt appear; interrupted message runs next with unfinished record | `test/team-engine.test.ts` "AC-04 stops the run and starts your waiting message with the unfinished record"; `scripts/smoke-team.cjs` "Interrupt is offered", "the waiting message cuts in" |
| TC-06 | Put `https://example.test/a_b` and `[the guide](https://example.test/guide)` in an answer and click them | Both open in the browser in order, link is blue, window stays on its page | `scripts/smoke-team.cjs` "links open in the browser", "a link is blue, and the window stays on its page" |
| TC-07 | Check token meters after a streaming reply and a whole-total reply | `R:`/`W:` add only this role's own request tokens, not cached history of a first-seen session | `test/team-meter.test.ts` "shows the text of a run while it goes, and adds its tokens to the role", "does not count the whole past of a session it sees for the first time" |
| TC-08 | Open **project chat** and send a message there | Channel name `#project chat`; every role reads it; feature chat still returns from the feature row | `test/team-channels.test.ts` "has one chat per project that is not a feature and cannot be deleted"; `scripts/smoke-team.cjs` "the project has its own chat", "back to the feature" |

## Regression risk

`src/main/team/mentions.ts` and `engine.ts` are shared with command steps and `@role:` endings; `src/renderer/markdown.ts` renders command output and document previews too.
