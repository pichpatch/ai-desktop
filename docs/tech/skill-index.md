---
title: Skills and roles
summary: How roles are defined, how each role's skill file is built, sub-agents, the skill index and installing official skills
owner: dev
feature: skill-index
updated: 2026-12-23
verified: fbe2019
code: src/main/team/roles.ts, src/main/team/skills.ts, src/main/team/sub-agents.ts, src/main/team/skill-index.ts, src/main/team/catalog.ts, src/main/team/store.ts, src/main/team/app.ts, src/renderer/catalog.ts, src/renderer/settings.ts
---

# Skills and roles

Business rules: [../business/skill-index.md](../business/skill-index.md) (owner: design).

## Purpose

The app has four built-in roles and lets you add your own. Each role gets one complete text file, built from its Skill and Documents parts, that its CLI is given at the start of a session.
Roles can also get sub-agents, a short index of your other installed skills, and skills you install from three official GitHub repositories.

## Depends on

- [chats.md](chats.md): the engine that starts role sessions and reads the role file.
- [clis-and-accounts.md](clis-and-accounts.md): how sub-agents are passed to each CLI, and model choices.
- [commands.md](commands.md): Sync also takes commands from the skills folder.
- [documents.md](documents.md): the Documents part and each role's documents folder.
- The dev-team skills folder, default `~/Documents/code/dev-team/skills`, set in Settings (`settings.yaml: skillsFolder`).
- `~/.claude/skills/`, `~/.claude/plugins/installed_plugins.json` and `~/.claude/settings.json` (`enabledPlugins` only), for the skill index.
- GitHub: `api.github.com` and `raw.githubusercontent.com`, for the Skill index of official skills.

## Where the code is

| Part | Code |
|---|---|
| Built-in roles, lead, names | `src/main/team/roles.ts:ROLES`, `src/main/team/roles.ts:LEAD`, `src/main/team/roles.ts:customName` |
| Default models, model checks | `src/main/team/roles.ts:defaultModels`, `src/main/team/roles.ts:validChoice`, `src/main/team/roles.ts:modelList` |
| Read a role from the skills folder | `src/main/team/skills.ts:readRole` |
| Build the role files | `src/main/team/skills.ts:buildSkills`, `src/main/team/app.ts:TeamApp.buildRoles` |
| App's copy of roles, rename, remove | `src/main/team/store.ts:Store.saveRole`, `src/main/team/store.ts:Store.renameRole`, `src/main/team/store.ts:Store.removeRole` |
| Sync | `src/main/team/app.ts:TeamApp.syncChanges`, `src/main/team/app.ts:TeamApp.sync` |
| Sub-agents | `src/main/team/sub-agents.ts:subAgentList`, `src/main/team/sub-agents.ts:subAgentSection`, `src/main/team/sub-agents.ts:codexAgentFile`, `src/main/team/store.ts:Store.codexSubAgents` |
| Skill index of installed skills | `src/main/team/skill-index.ts:buildSkillIndex` |
| Official skills | `src/main/team/catalog.ts:Catalog` |
| What a role is sent | `src/main/team/app.ts:TeamApp.engine` (`roleFile`) |
| Settings screen | `src/renderer/settings.ts:showSettings`, `src/renderer/settings.ts:drawSync` |
| Skill index screen | `src/renderer/catalog.ts:openCatalog`, `src/renderer/catalog.ts:showSkill` |

## How it works

**Roles.** `ROLES` is `dev`, `design`, `qa`, `cybersecurity`; `LEAD` is `design`: an unnamed chat message goes to it first. `BUILDER` is `dev`: a command asks it its own questions. Your own roles are the `*.md` files in `~/.ai-desktop/roles/` whose name passes `customName` (`/^[a-z][a-z-]{0,29}$/` and not a taken name such as `you`, `app`, `index`, `config`). `allRoles` is the built-in roles, then yours. A role may call any role but itself (`mayCall`).
Default models: `design` codex `gpt-6.3-astra`, `cybersecurity` codex `gpt-6.2-sol`, `qa` opencode `opencode-go/hy4-flash`, every other role claude `claude-sonnet-5-5`. A role has a primary and at most three fallbacks (`MAX_MODELS` 4). Settings can override these per role in `settings.yaml: models`.

**The app's copy.** On start, `TeamApp.buildRoles` copies each built-in role once from the skills folder with `readRole`. After that the copy in `~/.ai-desktop/roles/` is the truth; you edit it in Settings, and only Sync takes the folder's text again. `readRole` reads `{role}/SKILL.md` (Skill) and `{role}/docs.md` (Documents), strips front matter, and appends every other `.md` in the role folder, sorted, as `## File: {name}`. When `docs.md` exists, the skill's own `## Documents` section is dropped. Links are not followed: a link to another role's `SKILL.md` becomes `` `role` ``, any other local link becomes its words.

**Role files.** `buildSkills` writes `~/.ai-desktop/skills/{role}.md` = Skill + Documents + the `## AI Desktop` section (`appSection`: who it may ask, `team_ask`, push and PR rules, the endings the app reads). It also writes `compact.md` from `compact/SKILL.md` when the folder has one. Files are written to `.tmp` and renamed. `buildRoles` runs at start, after a role is saved, removed or synced, after the skills folder changes, and each time a role file is read for a session. If a built-in role is missing from the folder it returns an error that the window shows.

**What a role is sent** (`roleFile` in `TeamApp.engine`): its role file, then `Catalog.section` (installed skills for this role and AI), then the project's documents section, then `subAgentSection`.

**Rename and remove** (your roles only). `Store.saveRole` refuses a new name for a built-in role. Renaming moves default models, documents folders in every project, each feature's `config.yaml` roles, members and `{role}.yaml`, the sub-agents file, and the `.AI/{role}` memory files the repository does not track. Sessions of the old name end. `Catalog.moveRole` moves skill bindings. Removing deletes the role's files, models, folders entry and sessions; project files stay. Both are refused while the role has work (`TeamApp.busy`).

**Sync.** `syncChanges` lists built-in roles whose Skill or Documents differ (trimmed) from `readRole`, and commands that differ. The Settings panel shows changed lines (`changedLines`, an LCS diff) with a tick per item; `sync` replaces only the ticked ones and rebuilds. A command the app refuses is left as it was and named in the error.

**Sub-agents.** Each built-in role has a template (`dev`: `poc`, `feature`, `logic`; `design`: `wireframe`; `qa`: `test-writer`; `cybersecurity`: `code-scan`); your roles start with none. Saving a list writes `roles/{role}.agents.yaml` and ends the role's sessions. Claude gets them as `--agents` JSON, Codex as `-c agents.{name}.*` pointing at `roles/{role}.codex/{name}.toml`, OpenCode through `OPENCODE_CONFIG_CONTENT`; `agy` gets none, and a read-only consultant run gets none. A sub-agent's own model is used only when its CLI is the one running.

**Skill index of installed skills.** `buildSkillIndex` writes `skills/index.md` (one line per group) and `skills/index/{group}.md` (one line per skill: name, path, description). Groups are `personal` (`~/.claude/skills/*`, minus built-in roles) and each enabled user-scope Claude plugin. It is built with no model, writes only changed files, and removes stale group files. A failure is ignored: the index is only a help.

**Official skills (Skill index screen).** `Catalog` lists skills from `SOURCES`: `anthropics/skills`, `anthropics/claude-plugins-official`, `openai/plugins`. It reads `commits/main`, then the recursive git tree at that commit, and keeps the list in `plug-in/catalog.json`. A repository that fails keeps its old list and is named in `why`. Descriptions are read only for `SKILL.md` files whose hash changed, 12 at a time.
Install downloads the skill's folder, and when the skill lives in `plugins/{name}/` or `external_plugins/{name}/`, the whole plugin beside it. Files go to `~/.ai-desktop/plug-in/{source}/{repo path}` with a `.installed.json` (or `.plugin.json`) mark. Installing does not give a skill to anyone: you tick roles and an AI (`any`, `claude`, `codex`, `opencode`, `agy`) and the binding goes in `plug-in/applied.yaml`. Applying, editing, the replace list and uninstalling end the sessions of the roles that have the skill (`TeamApp.changeSkills`), and are refused while one has work.
You may edit an installed skill's text: it is saved as `.edited.md` and the downloaded `SKILL.md` stays; saving "" or the original text removes your version. A replace list (`.replace.json`) swaps keys in order; keys are suggested from `${NAME}`, `{NAME}`, `$ARGUMENTS` and `` !`cmd` `` found in the skill's `.md` files, with known values for `${CLAUDE_SKILL_DIR}` and `${CLAUDE_PLUGIN_ROOT}`. Then `{BASE}` (not `${BASE}`) becomes the real `plug-in` path. The role is told the same key-to-value pairs for the skill's other files, which are read from disk as downloaded.
`Catalog.section` caps one skill at 40,000 characters (cut short) and all of a role's skills at 100,000; past that, the role is only told the file path to read. Each skill is labelled as never overriding the role's rules; a plugin's agents, workflows and hooks are not loaded. A skill whose folder was deleted by hand is unbound the next time the list is opened (`TeamApp.listSkills`, `Catalog.orphans`). `Catalog.migrate` moves installs of the old `a__b__c` folder layout on start and ends those roles' sessions.

```mermaid
flowchart LR
  F[skills folder] -- once / Sync --> R[~/.ai-desktop/roles/]
  R --> B[buildSkills] --> S[skills/role.md]
  H[~/.claude skills + plugins] --> I[skills/index.md]
  G[GitHub, pinned commit] -- install --> P[plug-in/]
  S & P & D[documents section] & A[sub-agents] --> RF[roleFile -> CLI]
```

## Rules in code

- Install controls:
  - Only the three `SOURCES` repositories; requests go to fixed GitHub hosts, no redirects, 30 s timeout, `User-Agent: ai-desktop` only -> `src/main/team/app.ts:download`.
  - The commit must be 40 hex characters; a truncated tree is refused -> `src/main/team/catalog.ts:Catalog.readSource`.
  - Only blobs with mode `100644` or `100755` are listed; symlinks (`120000`) and submodules are dropped -> `Catalog.readSource`.
  - Every path part must match `^[A-Za-z0-9._@+()\- ]+$` and not be `.` or `..` -> `catalog.ts:safe`, checked when listing and again per file on download.
  - Files are fetched at the pinned commit from `raw.githubusercontent.com` and must match git's blob SHA-1 (`blob {len}\0` + bytes), else the install fails -> `Catalog.file`.
  - A file whose name is one of the app's own (`.installed.json`, `.edited.md`, `.replace.json`, `.plugin.json`, any depth, case-insensitive) is not written -> `catalog.ts:OWN`, `Catalog.fetchFolder`.
  - All or nothing: files go to a `.tmp-{uuid}` folder with `flag: "wx"`, mode `0o600` (nothing executable), then one rename; on failure the temp folder is removed -> `Catalog.fetchFolder`.
  - Size limits: a skill at most 400 files and 12 MB; a plugin 1,000 files and 30 MB -> `Catalog.fits`, `Catalog.install`.
  - If a `read` commit is given and differs from the listed one, install is refused -> `Catalog.install`.
  - Files a role might run are counted and shown before install (`exec` bit, script extensions, or no extension other than LICENSE/README and the like) -> `catalog.ts:runnable`, `src/renderer/catalog.ts:pluginNote`.
- An edited text has at most 100,000 characters; a replace list at most 50 pairs, key 200 and value 1,000 characters, key not blank -> `Catalog.edit`, `Catalog.replace`.
- Only an installed skill can be edited, given a replace list or applied; the AI must be one of `TARGETS` -> `Catalog.apply`.
- A custom role name: `/^[a-z][a-z-]{0,29}$/` and not a taken name -> `roles.ts:customName`.
- A built-in role keeps its name; Skill is required; Skill + Documents at most 60,000 characters -> `store.ts:Store.saveRole`.
- A model passed to a CLI cannot start with `-`; OpenCode only `opencode-go/`, `anthropic/` or `openai/`; a bad account id becomes `invalid` -> `roles.ts:validChoice`.
- At most 8 sub-agents; name `/^[a-z][a-z0-9-]{0,29}$/`, unique; `when` at most 300 and instructions at most 4,000 characters -> `sub-agents.ts:subAgentList`.
- Codex sub-agent TOML strings are JSON-escaped -> `sub-agents.ts:codexAgentFile`.
- Skill index: only plugin install paths that resolve inside `~/.claude/plugins`, user scope, not disabled; no line with control characters; `my-*`, `_shared`, `workflows`, `launcher` (the PM of a plain CLI session) and command skills left out -> `skill-index.ts:plugins`, `skill-index.ts:skillsIn`.
- Changing a role's skills ends its sessions and is refused while it has work -> `app.ts:TeamApp.changeSkills`.

## Data

- `~/.ai-desktop/settings.yaml`: `skillsFolder`, `models: {role: [ {cli, model, effort, account?} ]}`.
- `~/.ai-desktop/roles/{role}.md` (Skill), `{role}.docs.md` (Documents), `{role}.agents.yaml` (`[{name, when, prompt, model?: {cli, model}}]`), `{role}.codex/{name}.toml` (`developer_instructions`, `model`).
- `~/.ai-desktop/skills/{role}.md`, `compact.md`, `index.md`, `index/{group}.md`.
- `~/.ai-desktop/plug-in/catalog.json`: `{entries: [{id, source, dir, name, about, commit, files: [{path, sha, size, exec?}], unread?}], plugins: {"{source}/{dir}": files}, why}`.
- `~/.ai-desktop/plug-in/applied.yaml`: `[{id, role, ai}]`.
- `~/.ai-desktop/plug-in/{source}/{repo path}/`: downloaded files, `.installed.json` (the entry), `.edited.md`, `.replace.json` (`[{key, value}]`); a plugin root has `.plugin.json` (`{commit}`). Skill id is `{source}/{path with / as __}`.
- All app files are written with mode `0o600`, folders `0o700`.

## Tests

- `test/team-roles.test.ts`: roles, rename, remove, Sync, sub-agents in the store.
- `test/team-files.test.ts`: `readRole`, `buildSkills`, links.
- `test/team-sub-agents.test.ts`: `subAgentList`, `codexAgentFile`.
- `test/team-skill-index.test.ts`: `buildSkillIndex`.
- `test/team-catalog.test.ts`: listing, install checks, edit, replace, apply, migrate, `section`.
- `test/team-engine.test.ts`, `test/team-parse.test.ts`: `defaultModels`, `validChoice`, `mayCall`, CLI arguments.
- Renderer screens: `pnpm smoke:team` and by hand only.

## Known gaps

- Install passes the commit you read when the skill is open (`src/renderer/catalog.ts:readCommit`), so a skill changed since you read it is refused. Install from the table without opening the skill passes none and installs the current commit, still pinned and hash-checked.
- "Nothing executable" means no file mode bit. Scripts are still on disk, and a role given the skill may run them with full permissions; the UI only warns.
- `Catalog.install` is called straight from IPC, not through `changeSkills`. Downloading a missing plugin for a skill already applied changes `section` text without ending sessions, and no busy check applies.
- `docs/plan.md` says Settings chooses which plugins the skill index lists; `buildSkillIndex` has a `hidden` parameter but `TeamApp.buildRoles` never passes one, and no setting exists.
- `docs/plan.md` file layout omits `roles/` and `plug-in/`.
- The top comment of `src/renderer/settings.ts` repeats "the skills folder" twice.
- The official list is read from GitHub only when `catalog.json` is empty or you press Refresh; it can be old without saying so.
- Unknown: whether `TeamApp.buildRoles` on every role-file read is costly with many installed plugins; not measured.
