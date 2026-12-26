---
title: Tutorial
summary: The user's guide inside the app: the Tutorial page, its seven cards and the tours that point at the real controls
owner: design
feature: tutorial
updated: 2026-12-26
verified: d10c601
code: src/renderer/tutorial-core.ts, src/renderer/tutorial.ts, src/renderer/index.html
---

# Tutorial

## Purpose

A new owner learns the app's conventions on the real screen (naming a role with `@`, starting a command with `/`, what `R:` and `W:` mean, the gray dot, a feature's right-click menu) instead of from a written manual that goes stale. There is no user manual: this is the guide.

## Who

- **Owner** only. Every card and every step is for the one user of the app.

## Rules

- BR-1: **? Tutorial**, above **⚙ Settings**, opens the Tutorial page: seven cards, one per task, in this order: sign in to your AIs; create a project and a feature; talk to the team; run a command; see what it costs; keep working when an AI reaches its limit; find what the team knows (`TOURS`).
- BR-2: **Show me** starts the card's tour: the window dims, a ring marks one real control and a step box beside it says what it does, with **Back**, **Next** (**Done** on the last step) and **End tour**.
- BR-3: A tour only points. It never sends a message, creates, saves or deletes, so it uses no quota. It may switch the page or the Settings tab, show the project form, open a role's Agents and show a side panel (`SHOWS`).
- BR-4: Nothing in the window reacts during a tour except the step box. In the two "Try it" steps the message box is empty and takes typing, its suggestions can be picked, and Enter and **Send** never send.
- BR-5: When a tour ends, by **Done**, **End tour** or Esc, the app is as it was: the page it started from, the form, Agents and the side panels as before, and the draft back in the message box.
- BR-6: A step is shown only when its control is there; the count is of the steps shown. The tour never draws sample content. A control that goes away during its step moves the tour to the next step.
- BR-7: A card is ready when its tour has a step to show and, for the five cards that need one, a feature's chat is open. Otherwise **Show me** is disabled and the card says why: "Needs a feature: create one first." or "Open a feature first." (`cardState`).
- BR-8: With no chat open, the empty chat's notice has **Show me how**, which starts the project tour. Nothing starts by itself, and nothing records which tours were taken.
- BR-9: Keys: → and ← move, except while typing; Esc closes an open suggestion list first and otherwise ends the tour. Focus is on **Next** at each step and returns to **? Tutorial** at the end.
- BR-10: The step box is inside the window and clear of the ringed control: below it, else above, else right, else left. Nothing is animated, and the dim and the ring use today's colours.
- BR-11: A change a user can see changes the card and the steps in the same commit.

## Flows

1. **First run.** Precondition: no project. Action: owner presses **Show me how**. Result: two steps, **New** and the project form; **Done** puts the form away.
2. **A task.** Precondition: a feature's chat is open. Action: **? Tutorial**, then **Show me** on "Talk to the team". Result: four steps over the message box, **Reply in thread** and a role; typing `@` in the second step lists the roles and sends nothing; **Done** returns to the Tutorial page.
3. **Not ready.** Precondition: the project chat is open. Result: the five cards that need a feature say "Open a feature first."

## Known gaps

- Not covered: Accounts and API keys, your own roles, sub-agents, the Skill index, Sync and Compact.
- Two things the old written manual said are not in a tour: checking the skills folder and the default models in **Settings** (the app warns when the skills folder needs setup), and that the app asks to create a role's documents folder before its first run.
- "Each reply" rings the answer's tokens in the Thread panel, where answers are drawn; the wireframe draws them in the chat.

## Links

- Technical (`dev`): [tutorial.md](../tech/tutorial.md)
- Wireframe: [ui-system/tutorial.html](ui-system/tutorial.html), confirmed by the owner on 2026-12-26.
- Issue: [#37](https://github.com/pichpatch/ai-desktop/issues/37)
