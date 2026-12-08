# Research notes: AI team desktop app (macOS)

Status: research only, no code. Checked 2026-12-07. Official pages showed few or no "last updated" dates, so re-check before relying on any wording. Local CLI versions: claude 2.1.311, codex 0.171.0, opencode 1.18.34, agy 1.5.25.

## 1. Provider terms on subscriptions

Hard rule for this app: never read, copy, store or reuse a subscription login token. Every finding below is judged against that rule.

### Anthropic (Claude Code)

Sources: [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), [Authentication](https://code.claude.com/docs/en/authentication), [Consumer Terms](https://www.anthropic.com/legal/consumer-terms) (effective Oct 8, 2025; fetched through a non-preapproved path, so treat quotes as short and re-read it).

| Question | What the pages say |
| --- | --- |
| Third-party app offering Claude.ai login or routing through subscription credentials | Not permitted ("does not permit third-party developers to offer Claude.ai login"). API keys are the route for developers. |
| End user signing in to the unmodified `claude` binary with their own subscription | Allowed, including where a platform hosts Claude Code. |
| A desktop app spawning `claude` (interactive, `claude -p`, Agent SDK) on the user's subscription | **Not stated either way.** Embedding Claude Code in a product needs the Commercial Terms, the binary must be unmodified, and each end user signs in with their own credentials. |
| Automated or non-human access | Consumer Terms section 3, item 7: needs an API key or explicit permission. |
| Limits | "Advertised usage limits ... assume ordinary, individual usage of Claude Code and the Agent SDK." |
| Several accounts to get around limits | Not addressed directly. `CLAUDE_CONFIG_DIR` for work and personal accounts is documented as a convenience. Sharing logins and bypassing protective measures is barred. |

Conclusion: an interactive terminal pane running the unmodified binary is the closest to the allowed case. Headless automated loops on a subscription are a gray area; use an API key for them, or ask Anthropic.

### OpenAI (Codex)

Sources: [Sign in with ChatGPT terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) (effective Nov 4, 2026), [Terms of Use](https://openai.com/policies/terms-of-use), [Codex auth](https://learn.chatgpt.com/docs/auth), [non-interactive mode](https://learn.chatgpt.com/codex/non-interactive-mode), [pricing/usage](https://learn.chatgpt.com/docs/pricing). Some Codex page content came from a model summary, not verbatim text.

| Question | What the pages say |
| --- | --- |
| Third-party apps using a ChatGPT plan | Allowed through "Sign in with ChatGPT" under its own terms (tokens stay local and user-controlled, plan used only for the app the user connected). This app does not use that flow. |
| App spawning the official `codex` CLI on a ChatGPT login | **Not addressed.** The docs say `codex exec` reuses saved CLI auth, that `~/.codex/auth.json` is to be treated like a password, and that API keys are the default for automation and CI. |
| Several accounts to bypass limits | **Prohibited**: "Creating multiple accounts, splitting usage, rotating accounts, or otherwise bypassing usage limits." Terms of Use also bars circumventing rate limits. |
| Background or automated use | Sign in with ChatGPT requires express consent before background use. |

Conclusion: failing over to a different provider is fine; rotating ChatGPT accounts is not.

### Google (Antigravity, `agy`)

Sources: [Additional Terms](https://antigravity.google/terms) (section 6), [FAQ](https://antigravity.google/docs/faq), [headless mode](https://antigravity.google/docs/cli/headless/), [usage](https://antigravity.google/docs/cli/commands/usage/). No dates shown. Forum threads (community, not official) said the opposite and quoted FAQ text that is not on the official FAQ now; the official pages win, but confirm they are current.

| Question | What the pages say |
| --- | --- |
| Wrapping `agy` in a third-party UI, headless mode, calling it as a tool or subagent from another harness | **Permitted** when running the unmodified harness through supported interfaces. |
| Using Antigravity OAuth tokens inside third-party software | Prohibited. |
| Using the harness as a raw model proxy for an external agent loop | Prohibited. Use a Gemini API key or Gemini Enterprise for that. |
| Sharing or pooling entitlements across users | Prohibited. One person with several accounts is not addressed. Violations can suspend access, with an appeal path. |

Conclusion: the most permissive of the three. Stay on the "wrapped CLI, no tokens" side and never use agy as a model backend for another agent loop.

### Summary for design

1. Failover is across providers. No account rotation within one provider, ever (explicitly banned by OpenAI, unaddressed but risky for Anthropic and Google).
2. The app launches official binaries and reads only their own status output.
3. Headless automation on a subscription: allowed by Google, unclear for Anthropic and OpenAI. Make it a per-CLI setting with a visible warning, default to interactive panes for Claude and Codex, and offer API keys (kept in each CLI's own config) for unattended work.
4. Ask each provider's support if the answer matters commercially.

## 2. openbot (reference)

Sources: [openbot.run](https://openbot.run/), [GitHub README](https://github.com/nightly-labs/openbot), [LICENSE](https://github.com/nightly-labs/openbot/blob/main/LICENSE), [commercial license](https://openbot.run/commercial-license), [provider architecture](https://github.com/nightly-labs/openbot/blob/main/docs/architecture/providers.md).

- **License:** PolyForm Noncommercial 1.0.0 (source-available, not open source). Personal and noncommercial use is free; commercial use needs a paid per-seat license. Do not copy its code. Ideas and features are not covered by the license, but check before reusing anything specific.
- **How it connects:** launches vendor CLIs as child processes over stdio, using the Codex app server and the Agent Client Protocol (ACP); uses each CLI's existing local login; keeps optional API keys encrypted locally. Supports Claude Code, Codex, OpenCode, Gemini through Antigravity, Cursor, Cline and more.
- **Overlap with this plan:** it already has agent teams with roles and instructions, hand-off between agents, provider switch that keeps role and conversation, plan-limit failover to a backup model, a handoff budget of about 32,000 characters (not semantic summaries), memory, and a mobile companion.
- **Not found there:** a fixed software-team role set with skills, a cross-subscription usage header, decision-level compression of the conversation, or a per-project "wait for reset or switch" popup naming project, role and task.

**Honest read:** the generic parts (team of agents, failover, handoff) already exist and are free for personal use. The differentiators here are the dev-team role system, per-role model and fallback table, decision-level compression, and the usage header. Recommendation: try openbot for an hour before committing, and build only if those differentiators matter.

## 3. How to read usage and detect limits (no credential access)

| CLI | Login status | Remaining usage | Limit signal |
| --- | --- | --- | --- |
| claude | `claude auth status` (JSON: loggedIn, authMethod, subscriptionType) | Status line JSON `rate_limits.five_hour` and `seven_day` (`used_percentage`, `resets_at`); only after the first API response in a session, subscribers only. `/usage` is interactive only (not documented for `-p`). | Hook `StopFailure` with matcher `rate_limit`; `Notification` matchers `quota_auto_resume_*`; stream-json `system/api_retry` with `error: rate_limit`. No documented reset time in the hook, and no documented exit code. |
| codex | `codex login status` | App-server protocol: request `account/rateLimits/read`, notification `account/rateLimits/updated` (fields `primary`, `secondary`, `usedPercent`, `windowDurationMins`, `resetsAt`, `rateLimitReachedType`). In a session, `/status`. | `rateLimitReachedType` in the snapshot. |
| opencode | `opencode auth list` | `opencode stats` gives token and cost history, not "remaining". API-key based, so remaining comes from the provider. | Provider errors in the event stream. |
| agy | not yet checked (no status subcommand seen in help) | `agy usage --json` works today: per model group, weekly limit remaining percent and reset time. Official docs also describe 5-hour limits. | Exit status or error text in `--output-format stream-json` (not yet tested). |

The Codex and agy figures come from running the commands and reading the local protocol schema on this machine; the Claude figures come from the docs only and are untested here. A Claude status-line script that writes its stdin to a local file is my inference, not a documented feature. It needs the user to set `statusLine` in settings, so the app should ask before touching that file.

Header design that follows: refresh after each task ends and when a limit hits (as you decided), plus a manual refresh and a slow background refresh. Show "as of" time per figure.

## 4. Structured control (for the log view)

| CLI | Non-interactive, structured | Add the shared folder |
| --- | --- | --- |
| claude | `-p` with `--output-format stream-json` and `--input-format stream-json`; `--resume`; `--append-system-prompt`; `--fallback-model` | `--add-dir` |
| codex | `codex exec --json` (JSONL events), `exec resume`; app-server protocol (JSON-RPC over stdio); `--output-schema` | `--add-dir`, `-s` sandbox mode, `-C` working dir |
| opencode | `opencode run --format json`, `--session`, `--agent`; `opencode acp`; `opencode serve` | not listed in `run --help` (to check) |
| agy | `agy -p --output-format stream-json` (also `--input-format stream-json`); `agy acp`; `--model`, `--effort`, `--mode` | `--add-dir` |

All four can be driven with structured events. Native ACP exists for opencode and agy, which would give one rich-UI path for those two. Not yet tested: that each CLI really reports a limit in a stable, parseable way. That is the first spike.

## 5. Risks

1. **Terms:** above. The main open question is automated headless use on Claude and ChatGPT subscriptions.
2. **CLI drift:** versions move fast (these four all changed flags recently). One adapter per CLI, a version check at startup, and contract tests against recorded output.
3. **Local process security:** agents run with your permissions. Keep each CLI's own approval prompts on by default. openbot's README warns that its agents run with `danger-full-access` and approvals set to never; do not copy that default.
4. **Shared data files:** `~/.ai-desktop/` will hold whatever is pasted into chat. Folder mode 0700, never committed, never sent to free or training models for client repos.
5. **Overlap with openbot:** see section 2.

## 6. Open items before the plan is final

- Run the limit-detection spikes per CLI (read-only, and only on a tiny test run the owner approves).
- Confirm `opencode run` can reach the shared folder (add-dir equivalent).
- Decide Claude header source: status-line file (needs a settings change) or run an interactive `/usage` probe.
- Re-read the Anthropic Consumer Terms directly (the fetch used a non-preapproved path).
- Decide whether to trial openbot first.

## 7. Step 0 results: free checks (2026-12-08)

No prompt was sent to any model, so no quota was used.

| Check | Result |
| --- | --- |
| Versions | claude 2.1.311, codex 0.171.0, opencode 1.18.34, agy 1.5.25 |
| Plain login shell (`zsh -lc`, empty environment) | Finds `codex` and `agy`. **Misses `claude` and `opencode`.** |
| Interactive login shell (`zsh -lic`) | Finds all four |
| `claude auth status` | JSON with `loggedIn`, `authMethod`, `subscriptionType`; exit 0 when logged in |
| `codex login status` | Text "Logged in using ChatGPT"; exit 0 |
| `opencode auth list` | Formatted text with colour codes: provider name and `api` or `oauth`. Six providers here, including OpenCode Go (`api`) and Anthropic (`api`) |
| `agy usage --json` | `status: SUCCESS`; `command.data.groups[].buckets[]` has `remaining_fraction`, `reset_time`, `window` |
| `agy models` | `gemini-4-hydrogen-low`, `-medium`, `-high`, `-xhigh` |
| Codex app server `account/rateLimits/read` | Works ([spike script](../spikes/codex_rate_limits.py)): `primary` (300 min) and `secondary` (10080 min) with `usedPercent`, `resetsAt`; `planType`, `rateLimitReachedType`, `rateLimitResetCredits` |

Not checked: what each command prints when logged out (that would mean logging you out).

**Design notes**

- OpenCode's `api` type does not mean pay-as-you-go: OpenCode Go is a subscription listed as `api`. The `[api]` label needs its own rule per provider.
- An agent on OpenCode with an `anthropic/` or `google/` model would bill that API key. These must show `[api]`.

## 8. Step 0 results: real runs (2026-12-08)

Ten runs with [run_spikes.py](../spikes/run_spikes.py): Claude Haiku 5.5 (4), Codex `gpt-6-luna` (2), OpenCode Go DeepSeek 4.1 Flash (2), agy Gemini 4 Hydrogen Low (2). All exited 0.

**What worked on all four**

- Headless run with all permissions skipped, structured JSON events, clean environment with no API-key variables.
- Reading and writing a folder outside the project folder (OpenCode needed only `--auto`, no add-dir flag). The project folder stayed clean.

**Cache reuse between two separate runs**

The second run kept the same roughly 3,000-token conversation but **replaced the last message**. So it did not test a request that only adds to the previous one.

| CLI | Second run: reused / sent | Conversation reused? |
| --- | --- | --- |
| claude, separate blocks | 14,014 / about 31,400 | No (CLI's own system prompt and tools only) |
| claude, one block | 14,014 / about 31,000 | No |
| codex | 13,056 / 22,417 | No |
| opencode | 1,792 / 15,507 | No |
| agy | 0 / 13,103 | No |

Inside one run, later model calls did reuse the cache on all four. Claude wrote its cache with the 1-hour lifetime.

**Usage and events**

- **Claude usage is readable from headless runs:** the stream has a `rate_limit_event` with `status` and, per window (`five_hour`, `seven_day`), `utilization` and `resetsAt`. Seen on 2.1.311. No settings change needed.
- Codex and OpenCode run events carry token counts but no remaining limit (Codex: use the app server).
- **Later the same day:** `claude -p "/usage" --output-format json` answers with the session and weekly percentages for free (`local_command` "usage", zero tokens and cost, seen on 2.1.311, also with `--safe-mode`). The app uses this; the text format is not a documented interface and may change.
- agy events: `init`, `step_update` (with token usage), `result`.
- Each Claude run loaded the user's hooks, 5 MCP servers and 66 skills.
- No limit was hit, so the limit error shape is still unseen.

**Not tested:** resuming a session, a strictly add-only second request, logged-out behavior.

## 9. Step 0 results: resuming a session (2026-12-08)

Eight runs with [run_resume_spikes.py](../spikes/run_resume_spikes.py): start a session with a roughly 3,000-token conversation, then resume it at once with one new line. All exited 0 and kept the same session id.

| CLI | Resume command | Reused / sent on the resumed call |
| --- | --- | --- |
| codex | `codex exec resume <id>` (no `-C` or `--add-dir`; run it from the project folder) | 21,888 / about 22,100 (99%). Its `usage` is a running total for the session. |
| agy | `--conversation <id>` | 10,731 / 13,024 (82%) |
| claude | `--resume <id>` | 17,778 / about 34,700 (51%) |
| opencode | `run --session <id>` | 6,016 / 15,240 (39%) |

One sample each, resumed within seconds. Why Claude re-wrote about half is not known; its loaded hooks, MCP servers and skills are a guess, untested.

Step 0 is done except what cannot be forced or was not worth logging out for: the real limit error and the logged-out output.
