---
title: Chats
summary: Feature chat, project chat, private chats, threads, reactions and who answers a message
owner: design
feature: chats
updated: 2026-12-26
verified: fbe2019
code: src/main/team/mentions.ts, src/main/team/prompt.ts, src/main/team/engine.ts, src/renderer/team.ts, src/renderer/markdown.ts
---

# Chats

## Purpose

The owner talks to the whole team or to one role in one place, sees who is answering and what each answer cost, and keeps the conversation the roles read short and relevant.

## Who

- **Owner**: writes in any chat, names roles with `@role`, reacts, replies in a thread.
- **Role**: reads the feature chat and the project chat, answers when named or when the task is clearly its own, otherwise reacts with 👀.

## Rules

- BR-1: Each feature has a chat; each project has a **project chat** for the project and its documents. Every role reads both.
- BR-2: `@role` words at the start of a message name who must answer; suggestions appear as you type.
- BR-3: Without a name, `design` answers first unless it is clearly another role's task; the others react with 👀 or reply `not related`. A problem seen on a screen is `qa`'s to reproduce first, any other bug is `dev`'s, and a release check, a draft release or a full test is `qa`'s.
- BR-4: Answers go in a thread under the owner's message; **Reply in thread** continues with the roles in it.
- BR-5: A private chat with one role is per feature and only that role reads it; it links to the threads that role replied in.
- BR-6: A role gives another role work only through `@role: request` lines at the end of its final reply; at most 3 levels deep, one call asks again at most 5 times, and one owner message leads to at most 50 runs; the app never asks the owner to continue.
- BR-7: A message to a busy role queues, with **Interrupt**.
- BR-8: Reactions: 👀 👍 ✅ ❤️ 🎉 🤔; `:eyes:` and the like show as emoji.
- BR-9: Messages show as markdown with mermaid, YAML, JSON and HTML (preview runs no script); web addresses open in the browser.
- BR-10: `R:` / `W:` show tokens read and written, per reply and per role in the feature.

## Flows

1. **Unnamed message.** Precondition: a feature chat with four roles. Action: owner sends a message without `@`. Result: every role is called; `dev` or the clearly owning role answers in the thread; the others show 👀.
2. **Named message.** Action: owner starts with `@qa`. Result: `qa` answers; the others may add only what their domain must.
3. **Private chat.** Action: owner picks a role in the Roles list. Result: the private chat with that role shows; **Show all roles** goes back.

## Known gaps

- Every message calls every role, so an unnamed message uses more quota than calling one role (README, Chats).
- Unknown: whether a role that is not named should be called at all; this is an open cost and value question for the owner.

## Links

- Technical (`dev`): [chats.md](../tech/chats.md), [chats-prompt.md](../tech/chats-prompt.md), [chats-questions.md](../tech/chats-questions.md)
- QA (`qa`): [chats.md](../qa/chats.md)
- Security (`cybersecurity`): [chats.md](../security/chats.md)
- Wireframe: none.
