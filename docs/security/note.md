---
title: Project security policy
summary: Threat model, trust assumptions, general security requirements, privacy and risk decisions
owner: cybersecurity
feature: project
updated: 2026-12-23
verified: aa55d2d
---

# Project security policy

## Threat model

AI Desktop is a macOS Electron application for a single local owner. Its renderer communicates with the main process via IPC. The main process runs third-party AI CLIs, opens project folders, stores settings and exchanges data with external services. Roles are AI workflow identities. The product delegates substantial authority to a model that runs with the owner's operating-system permissions.

| Asset | Boundary and plausible abuse |
| --- | --- |
| Project source, uncommitted changes, GitHub repository | A malicious repository, tool output, Issue or model response persuades a privileged agent to read, modify or publish unintended files. |
| API keys, CLI sign-in sessions and personal data | A local process or agent reads a secret, uses the owner's paid account, or includes it in a prompt, transcript or log. |
| Conversation, memory and review decisions | A prompt injection or confused routing causes data to cross a project, role or provider boundary or fabricates approval. |
| Main process and owner machine | Rendered Markdown, HTML, malformed IPC, installed skill content or a compromised dependency attempts native code execution. |
| External targets and accounts | An agent accesses an unauthorized network target, incurs cost or performs an external action beyond the owner's request. |

The owner, macOS user account, installed CLI binaries and enabled skills are part of the trust model. Project content, network responses and generated output must be considered potentially adversarial. Review controls and role instructions can reduce unintended behavior. Full-permission agent execution gives an agent the ability to bypass project-level conventions.

Unknown: no evidence establishes a multi-user server, tenant isolation, an app-managed login system or a sandbox that confines ordinary agent runs to a project.

## Security review and release policy

- Require a testable SEC requirement in the Issue for changes involving credentials, permissions, private data, paid usage, filesystem access, external actions or new IPC surfaces. Include input, safe outcome and what data may be stored or returned.
- Verify the exact PR head and each security requirement against the diff, then record code evidence and test results. Critical and high findings block release. Only the owner accepts risk. Retest original evidence on a fix before closure.
- Review identity, provenance, maintenance, advisories, license, install scripts and transitive changes before approving an added or upgraded dependency. A conditional approval names the exact pinned version.
- Keep detailed penetration-test artifacts in a private, git-ignored `.pentest/` working directory. Keep ordinary tests in `.test/` eligible for version control. Verify that no private artifact is already tracked before publication. Public Issues carry sanitized summaries. Never record actual credentials or real personal data.
- Active penetration tests require explicit owner consent naming the application and target and a disposable local copy. Verify the local target before each new scope. No production, shared environment, destructive or denial-of-service tests. For AI Desktop, use stand-in CLIs, dummy data and isolated application storage.
- For a product API document, add a Security section linking its requirements and controls to the relevant checklist. Electron IPC constitutes the application's privileged interface. External providers have their own authentication and authorization.

## Data and privacy

Project text, code, chat messages, session identifiers and role memory may contain the owner's or another person's personal data. The purpose is continuity of AI-assisted work. A model receives prompts and context according to the selected CLI and account. Provider-side retention and processing are outside the application controls inspected here.

- Minimize prompts and reports to data needed for the task. Use synthetic data for test evidence.
- Treat local conversations, project memory, CLI histories and audit records as sensitive. Keep secrets out of them and out of repository history.
- Keep account credentials encrypted at rest, limit their exposure to the selected process, delete saved copies when removed, and rotate a leaked credential.
- Unknown: retention period, deletion coverage across provider-side histories, backups and local CLI caches, and applicable privacy-law obligations. No Thailand PDPA or other compliance claim is established.

## Risk decisions

The owner made these decisions on 2026-12-23:

- The app retains `/pentest` target-specific confirmation for nonlocal targets, with corrected local hostname classification. Cybersecurity's active-testing policy remains local-only and requires explicit owner consent. See [commands.md](commands.md).
- Ordinary permission confirmations may automatically answer Yes after 30 minutes. Recommended choices are first and may be selected automatically. Production access and writes and paid-key runs must wait for explicit owner input. Cybersecurity's explicit consent requirements for active testing and reading real credential files continue to apply. Missing required input must wait for a real answer.
- Full-permission roles may read each other's on-disk private chats. Privacy in the app denotes automatic prompt routing. See [chats.md](chats.md).
- The owner accepted CLI run tokens in process arguments under the single-owner trust model. The bridge must still enforce per-run identity and token invalidation. See [team.md](team.md).

Other open gaps are recorded in the feature checklists.

## Verification scope

Documentation baseline checked against commit `fbe2019` on 2026-12-23 using repository source, existing documentation and test source. Concurrent working-tree changes were present. The owner decisions and pending command requirements were updated against `aa55d2d` on 2026-12-23. Other feature baselines retain their own verified commits. No application was started, no service probed, no real credential or production configuration inspected, and no external vulnerability or dependency advisory check performed.
