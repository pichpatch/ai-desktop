---
title: CLIs and accounts security checklist
summary: API key storage, usage requests, CLI environments, log redaction and terminal lifecycle
owner: cybersecurity
feature: clis-and-accounts
updated: 2026-12-23
verified: fbe2019
code: src/main/team/accounts.ts, src/main/opencode-usage.ts, src/main/env.ts, src/main/team/runner.ts, src/main/team/app.ts, src/main/team/store.ts, src/main/terminal.ts, src/main/status.ts, src/main/usage.ts, src/main/clis.ts
---

# CLIs and accounts security checklist

## Threats

API keys give access to paid services. Terminal and CLI output can disclose account or personal data. An inherited credential or mismatched account can bill the wrong owner or leak credentials to an unintended process. A compromised CLI can reach other files owned by the OS user.

## Requirements and controls

| Requirement | Control and status | Test case |
| --- | --- | --- |
| SEC-01 — Reject invalid key submissions or unavailable encryption; persist only encrypted secret bytes and nonsecret account metadata. | `src/main/team/accounts.ts:Accounts.add` and `src/main/opencode-usage.ts:OpencodeUsage.save` validate input and require vault encryption. Key files use mode 0600. | With fake vault, test encryption failure and valid synthetic key. Require no plaintext in persisted files or list output. Existing `test/team-accounts.test.ts` and `test/opencode-usage.test.ts`. |
| SEC-02 — A model must receive only its selected account's matching provider key; a missing or incompatible account must fail rather than silently switch. | `src/main/team/accounts.ts:Accounts.problem` and `open` validate account/provider; `src/main/team/app.ts:run` injects the selected key into `src/main/env.ts:childEnv` output. Partial: environment filtering is pattern-based and is not a general secret isolation boundary. | Seed a synthetic API-key environment and a wrong-provider account. Verify filtering, refusal and correct account variable. Existing `test/main.test.ts`, `test/team-accounts.test.ts`. |
| SEC-03 — The OpenCode usage key must only be sent to the fixed HTTPS usage endpoint; redirects and errors must not expose it. | `src/main/opencode-usage.ts:OpencodeUsage.read` uses `USAGE_URL`, an authorization header, redirect error, timeout and generic exception handling. | Mock response and redirect failure. Assert exact URL, redirect setting, no key in returned usage or error and zero fetches when no key. Existing `test/opencode-usage.test.ts`. |
| SEC-04 — Removing an API account or forgetting a usage key must remove its saved key file and prevent later use. | `src/main/team/accounts.ts:Accounts.remove` removes metadata and key; `src/main/opencode-usage.ts:OpencodeUsage.forget` deletes the usage key file. | Remove synthetic account and usage keys and attempt subsequent open/read. Require refusal or no request. Existing account and usage tests. |
| SEC-05 — A credential must never be displayed, included in a prompt or persisted in a log. | `src/main/team/runner.ts:runCli` redacts literal selected keys from parsed CLI output and buffered messages on a best-effort basis. `src/main/team/store.ts:Store` uses private modes for root and YAML writes. Partial: transformed secrets, other inherited credentials, CLI-owned logs and external provider storage remain outside this redaction. | Stand-in CLI emits synthetic key in final message, chunks, errors and tool event; check records and renderer output. Existing `test/team-files.test.ts`. Add coverage for any uncovered form. |
| SEC-06 — Closing the app must stop the terminal processes it starts, and invalid terminal selection must be refused. | `src/main/terminal.ts:startTerminal` and `src/main/main.ts:register` restrict CLI terminal setup and handle stopping; the quit handler waits for terminal shutdown. | Start a stand-in terminal, close and quit, then check child termination. Existing `test/terminal.test.ts` and `pnpm smoke`. |

## Trust boundary

Keys are encrypted through Electron safeStorage backed by the macOS Keychain in production. This protects against casual inspection of saved files. A selected CLI receives the decrypted API key and runs with the owner's permissions; it may have its own credential storage and session history. Removal of app-managed keys does not revoke provider-side credentials or erase copies already retained elsewhere.

Unknown: real Keychain integration behavior with actual keys, provider-side retention, and whether all CLI-owned outputs avoid credential or personal-data exposure.
