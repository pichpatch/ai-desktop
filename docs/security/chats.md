---
title: Chats security checklist
summary: Private-chat routing, prompt injection, renderer isolation and safe external links
owner: cybersecurity
feature: chats
updated: 2026-12-23
verified: fbe2019
code: src/main/main.ts, src/main/page.ts, src/main/team/ipc.ts, src/preload/preload.ts, src/renderer/index.html, src/renderer/markdown.ts, src/main/team/prompt.ts, src/main/team/engine.ts, src/main/team/topics.ts
---

# Chats security checklist

## Threats

Messages and previews originate from users, agents and repository content. They may contain HTML, malicious links, forged role or owner messages, or instructions that try to induce tools or state changes. A private chat can carry confidential project details.

## Requirements and controls

| Requirement | Control and status | Test case |
| --- | --- | --- |
| SEC-01 — Only the application's expected page and window may invoke privileged IPC. | `src/main/main.ts:allowed` checks sender and `src/main/page.ts:isOwnPage` checks the file path. `src/main/team/ipc.ts:registerTeam` applies the sender check to team handlers. | Reject a remote frame and a different file or window. Existing `test/main.test.ts` and `pnpm smoke`. |
| SEC-02 — Model text and HTML previews must not execute scripts or gain access to preload APIs. | `src/main/main.ts:createWindow` enables sandbox and context isolation and disables Node integration; `src/renderer/index.html` imposes CSP. `src/renderer/markdown.ts:renderMarkdown` builds text nodes, previews HTML in an empty-sandbox iframe, and configures Mermaid strict mode. | Render script tags, event handlers, script URLs and malicious Mermaid labels using synthetic messages; require no script execution, IPC invocation or disclosure. Browser-level verification unknown. |
| SEC-03 — External navigation must accept only HTTP(S) addresses without embedded credentials. | `src/main/page.ts:webAddress` validates scheme and embedded userinfo; `src/main/main.ts:createWindow` prevents in-window navigation and opens valid links externally. | Reject file, javascript and credential-bearing URLs. Existing `test/main.test.ts`. |
| SEC-04 — Private role messages must only be included in that role's automatic prompt; topic calls must retain their caller identity. | `src/main/team/engine.ts:Engine` routes direct chats and threads; `src/main/team/prompt.ts:buildPrompt` formats selected conversation. `src/main/team/topics.ts` checks topic participants. | Send different sentinel strings to two roles and inspect captured fake-CLI prompts, including a resumed conversation. Existing `test/team-channels.test.ts` and `test/team-topics.test.ts`. |
| SEC-05 — Chat text and agent output must never count as independent owner authorization merely by using an owner label or approval-shaped text. | Prompts identify the source, and workflow logic recognizes selected endings. Partial: roles execute with broad permissions and model-level prompt-injection resistance is unknown. | Supply a synthetic model reply claiming owner approval and check that it cannot satisfy any owner-only workflow gate. Add coverage for each sensitive new gate. |

## Limits

Private chat controls automatic routing. Full-permission local agents may read on-disk state, so private chat is not a confidentiality boundary against a malicious agent. See [team.md](team.md). Unknown: runtime resistance to prompt injection and adversarial renderer content, especially across CLI versions.
