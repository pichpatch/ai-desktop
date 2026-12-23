---
title: CLIs and accounts acceptance criteria and test cases
summary: Acceptance criteria for CLI status, usage, terminal, Keychain accounts, settings and Sync
owner: qa
feature: clis-and-accounts
updated: 2026-12-23
verified: fbe2019
code: src/main/clis.ts, src/main/status.ts, src/main/usage.ts, src/main/terminal.ts, src/main/env.ts, src/main/team/accounts.ts, src/renderer/renderer.ts, src/renderer/settings.ts
---

# CLIs and accounts

Business rules: [../business/clis-and-accounts.md](../business/clis-and-accounts.md). AC numbers are local to this document.

## Acceptance criteria

| AC | BR | Given | When | Then |
| --- | --- | --- | --- | --- |
| AC-01 | BR-1 | App launched from Finder with a short `PATH` | Owner opens **CLIs** | Four CLIs show `logged-in`, `logged-out`, `not installed` or `unknown`; one terminal opens for sign-in or manual use; the terminal is never recorded; no subscription token is read or stored |
| AC-02 | BR-2 | Usage windows known for an AI | Owner hovers or focuses the header, or a run ends | Header shows each AI's lowest remaining share or `?`; detail shows each window, its reset time and API accounts; `R:` / `W:` token counts are separate |
| AC-03 | BR-3 | OpenCode Go usage key not yet set | Owner presses **Add usage key**, then **Forget key** | Key is encrypted with the macOS Keychain, sent only to OpenCode's usage address, never shown in the window, and removed on Forget; a refused Keychain or bad network leaves no saved key |
| AC-04 | BR-4 | Named API key added in Settings | Owner adds a key and assigns it to a model | Key is stored encrypted and listed by name and AI only; the model shows `[api]` and its run gets only that AI's (or provider's) key variable; an invalid or missing account id refuses the run rather than falling back to sign-in |
| AC-05 | BR-5 | Settings → General open | Owner sets default models and skills folder | New features start with those models; skills folder defaults to `~/Documents/code/dev-team/skills`; saved bad default models or plugins are checked on read |
| AC-06 | BR-6 | App's own copy of a role or command differs from the skills folder | Owner presses **Sync**, ticks entries and confirms | Sync lists only differences (with `+` lines); only ticked copies are replaced; a command refused by validation is left as it was and named |
| AC-07 | BR-7 | Agents run with all permissions | Any agent run | Keychain encryption protects from casual reading only, not from an agent; API key variables are stripped from subscription runs |

## Test cases

Run status: **not run** in this documentation pass (at `fbe2019`; no test results claimed).

| ID | Steps | Expected | Automated test / smoke |
| --- | --- | --- | --- |
| TC-01 | Launch via `scripts/smoke.mjs` through `/usr/bin/open` with only `HOME` and `USER`; read statuses, open Claude terminal, press arrow, stop, quit with terminal open | Statuses read; terminal works; no process left after quit; screenshots saved in a private folder | `scripts/smoke.mjs`, `scripts/smoke-main.cjs`; `test/main.test.ts` "reads claude without keeping personal fields", "finds only executables", "removes API keys and parent-session variables from child processes" |
| TC-02 | Read each CLI's login and usage answer, including warnings on stderr, bad numbers and bad reset times | Status and windows parsed; share kept between 0 and 100; bad reset time or unreadable number dropped; hanging read ends cleanly | `test/status.test.ts` "reports every CLI as not installed when none is found", "reads stdout even when a warning with braces is on stderr"; `test/usage.test.ts` "keeps the share left between 0 and 100 and drops a bad reset time", "leaves nothing running after an answer" |
| TC-03 | Set OpenCode Go key, read 5 hour / weekly / monthly usage, then break network or key file and forget the key | Key encrypted and private, sent only to usage address; survives no network or damaged key file; nothing saved when encryption fails | `test/opencode-usage.test.ts` "shows the 5 hour, weekly and monthly windows", "keeps the key encrypted and private, and sends it only to the usage address", "survives no network, an answer that is not JSON and a damaged key file" |
| TC-04 | Add account `work` for `claude`, then select it as a fallback default model | Account listed without key; key gone from window and inputs; fallback shows `Fallback 1: claude · claude-haiku-5-5 · work` | `test/team-accounts.test.ts` "stores no readable key, lists name and AI only, and removes the key file", "gives the one variable of the AI, and of the provider for OpenCode", "refuses another AI's account…"; `scripts/smoke-team.cjs` "the account is listed", "the key is gone from the window", "a default fallback is added" |
| TC-05 | In header, focus Claude usage detail; change the stand-in remaining share and finish a run | Focus shows `5h: 55% left`; header rereads after a run and names API accounts | `scripts/smoke-team.cjs` "focus opens the detail", "the header is read again after a run", "the header names the account" |
| TC-06 | Change `qa/SKILL.md` in the skills folder, press **Sync**, confirm; separately change a command file and Sync | Sync shows one `+ New rule` difference and replaces only the ticked role; changed commands taken, refused command left as it was and named | `test/team-roles.test.ts` "keeps its own copy of a built-in role, until Sync replaces the ones you chose", "takes the commands of the skills folder with Sync…"; `scripts/smoke-team.cjs` "Sync shows what differs", "Sync replaces the ticked role" |

## Regression risk

`src/main/env.ts` and `accounts.ts` are on every CLI run; `status.ts` and `usage.ts` are called at start, before a run, after a run and on a header press. `src/main/team/store.ts` holds the skills-folder path and default models used by `team` and `chats`.
