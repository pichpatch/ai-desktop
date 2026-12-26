---
title: Tutorial
summary: How the Tutorial page and its tours are built: the content table, the pure rules, the shell, the control names and the tests
owner: dev
feature: tutorial
updated: 2026-12-26
verified: d10c601
code: src/renderer/tutorial-core.ts, src/renderer/tutorial.ts, src/renderer/team.ts, src/renderer/index.html, src/renderer/style.css, test/tutorial.test.ts, scripts/smoke-team.cjs
---

# Tutorial

Business rules: [../business/tutorial.md](../business/tutorial.md). Everything is in the window; the main process has no part and nothing is stored.

## Files

- `src/renderer/tutorial-core.ts`: the content (`TOURS`: 7 cards, 24 steps) and the rules, with no page, storage or bridge inside. It is an ES module, so `test/tutorial.test.ts` imports it directly.
- `src/renderer/tutorial.ts`: the shell. It draws the cards, the dim, the ring and the step box, and is the only caller of the rules. Loaded last in `index.html` as `<script type="module">`; it uses the globals of `team.js`.
- `src/renderer/team.ts`: `tutorialHooks` (filled in by the shell: `start`, `redraw`, `running`), the control names on the rows it draws, `showView("tutorial")`, and the refusal to send while a tour runs (`sendMessage`, `sendReply`).

## Rules in code

- `availableSteps(tour, present)`: the steps whose control is there. The shell's `present` is: the element exists and is not `hidden` (the project form excepted, since its step shows it).
- `cardState(tour, app, steps)`: ready or the reason beside the button.
- `nextIndex(index, count, key, typing)`: buttons and keys; `ENDED` ends the tour.
- `placeBox(area, box, win)`: below, above, right, left, with `MARGIN` 8 and `GAP` 12.
- `runTour(steps, actions)`: for each step `restore`, then the step's `show` names, then `draw`; at the end `restore`, then `close`. `retake` replaces the steps when a control went away. The actions are all a tour can do; `SHOWS` lists every name a step may show.

## The shell

- **Before and after.** `start` notes the page, the project form, `editing`, the right panel, the projects panel, the two stored panel values and the draft; `restore` puts them back, and `close` returns the draft.
- **Held window.** A step sets `inert` on `#view-team`; a "Try it" step sets it on everything around the message box and its list instead, so those two stay usable. Only what the shell set is undone.
- **Following the control.** While a tour runs, each animation frame looks the control up by name and moves the dim, ring and box when its rectangle changed. This covers a redraw, a scroll, a resize and a sliding panel. In a "Try it" step the ringed area is the message box with its open list.

## Control names

`data-tutorial-target` on the control. Static, in `index.html`: `settings`, `tab-clis`, `cli-list`, `new-project`, `project-form`, `composer`, `command-steps`, `tab-commands`, `usage`, `models`, `model-form`, `docs-search`, `docs-tree`. Set when a list is drawn, on the first that fits: `new-feature`, `documents`, `feature-row` (the open chat's project, else the first; the open feature, else the first) in `drawProjects`; `role-row`, `agents`, `role-tokens`, `role-gray` in `drawRoles`; `reply-in-thread` in `drawChat`, on the first message that has a reply; `reply-tokens` in `drawThread`. A new step needs its name in one of these places.

## Tests

- `pnpm exec vitest run test/tutorial.test.ts`: the content, available steps, cards, keys, the step box and the run, named by the Issue's `TC-` ids.
- `pnpm smoke:team`: the page and every tour in the built app, with real clicks and keys through `webContents.sendInputEvent`, and every request to the main process noted (`asked`) to prove a tour only reads.

## Keeping it true

A change a user can see updates the card and the steps in `TOURS` in the same commit, with the words `design` gave, and the PR says `Tutorial: updated {what}` or `Tutorial: no change needed ({reason})`.
