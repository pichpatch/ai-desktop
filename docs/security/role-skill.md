---
title: Cybersecurity role comparison
summary: Differences between the active AI Desktop role and the dev-team reference skill
owner: cybersecurity
feature: project
updated: 2026-12-23
verified: fbe2019
---

# Cybersecurity role comparison

Reference inspected on 2026-12-23 at dev-team commit `1f5045a`, in `~/Documents/code/dev-team/skills/cybersecurity/`. The requested `~/code/dev-team` path does not exist on this machine. The reference contains `SKILL.md`, `docs.md` and `test-users.md`.

| Area | Comparison |
| --- | --- |
| Core responsibilities | Match: threat-based requirements before build, security diff review, dependency trust checks, local penetration testing and evidence-based findings. |
| Authorization and boundaries | Match: never modify app code, never probe shared or production targets, explicit consent for local active tests, no real secrets without file-specific consent, and only the owner accepts risk. |
| Test users | Match: three shared local-only accounts, no password or role changes, and no manual creation when seed data is missing. AI Desktop currently has no app-managed account login that needs those seeded users. |
| Document ownership | Match: cybersecurity owns its security folder and the Security section of dev's API documents. |
| Documentation precision | Reference additionally requires one index line with search terms, documents about 200 lines or less, facts written once, references by `path:symbol`, explicit Unknown labels and feature SEC requirements linked to the enforcing control. Active AI Desktop instructions include the template and freshness check but omit these additional details. This documentation follows the reference's more specific format. |
| AI Desktop orchestration | Active role adds direct role chats, document-folder assignments, topic tools, reactions, memory, app-controlled push/PR ownership and role-specific helper configuration. The reference role describes plain CLI sessions and PR-scoped work. |
| Added skill | Active role includes Claude Security as an optional job workflow. It is subordinate to the role's no-code-change, no-production-test and consent rules. It is absent from the reference role files. |
| Pentest command | The reference role requires explicit local-only consent; the application's target classification and confirmation differ. See [commands.md](commands.md) SEC-03. |

## Alignment recommendation

Bring the reference's documentation precision clauses into AI Desktop's stored cybersecurity Documents text via the normal role sync/review workflow. Preserve the app-specific routing and tool instructions. Keep the same local-only and explicit-consent policy in both role and command definitions. Changes to the installed role settings or application code require the owning role or owner's action.
