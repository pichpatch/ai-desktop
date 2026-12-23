---
title: UI notes
summary: The colours, rules and preferences that keep AI Desktop's screens consistent, and what is missing
owner: design
feature: project
updated: 2026-12-23
verified: fbe2019
code: src/renderer/style.css, src/renderer/index.html
---

# UI notes

## Colours in use

One dark theme, eight flat tokens in `src/renderer/style.css` `:root`. There is no light theme and no `prefers-color-scheme` rule.

| Token | Value | Use |
| --- | --- | --- |
| `--bg` | `#14161a` | Window background |
| `--panel` | `#1b1e24` | Panels |
| `--line` | `#4a5261` | Borders |
| `--text` | `#e8eaed` | Body text |
| `--muted` | `#9aa3b2` | Secondary text |
| `--green` | `#3fb950` | Free, logged in |
| `--red` | `#f85149` | Working, error |
| `--gray` | `#6e7681` | Needs fixing, not available |

## Rules

- A role's state is a dot: green free, red working, gray needs fixing. Unknown: whether each dot also has a text label, since colour alone may not carry meaning.
- Agent output is shown as text; HTML previews run in a frame with no script.
- Everything on one row (label, field, picker, button, icon) shares one middle line, set in the shared row style.

## Gaps against the design system

- The tokens are one layer, named by colour (`--green`), not by purpose (`--success`). Primitive, semantic and component layers are not built.
- There is no Storybook and no component library: screens are styled in `style.css` and built in `src/renderer/*.ts`.
- Contrast is not verified against WCAG 2.2 AA.

Any change here is a change to shared tokens and needs the owner's approval first.
