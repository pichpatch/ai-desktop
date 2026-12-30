# Plan: the AI team on the web, with guests

Status: approved 2026-12-29. Phase 1 steps 1 to 3 and 6 are built, and step 4 but for going online; the rest is not. Changed 2026-12-29: one team, the owner's, with customers as guests in a project. It replaces the earlier ideas of a shared server for tenants and of one laptop per customer.
The desktop app's own plan is [plan.md](plan.md). This plan replaces its section 8 for multiple users and use from a phone.

## 1. Purpose

The owner works with their AI team from any browser or phone, and can invite a customer into one project to talk to the team, as an external person is invited to a Slack channel.

## 2. Who

| Word | Meaning |
| --- | --- |
| Owner | The team is theirs. Sees and does everything |
| Guest | A person invited to one project, or several, one by one. Sees only the **shared channel** of each |
| Agent | One role in one project, with its own context and memory |
| Shared channel | One chat per project, for the owner, its guests and the agents. Everything else (feature chats, private chats, other projects, settings) stays internal |

## 3. Decided by the owner

1. It is the owner's team. Other people do not get their own team or environment.
2. Only the owner invites, per project. A guest can talk to the agents directly.
3. No credential is ever given or shown in the app.
4. Anything that touches production needs the owner's approval. Merging on GitHub follows the project's setting.
5. AI Desktop runs on a MacBook or a Linux server and is used from a browser. Mobile apps can come later. Windows stays supported for the desktop app, not for sandboxes.
6. Each project has its own Docker sandbox, so an agent cannot reach another project.

## 4. How it fits together

```mermaid
flowchart LR
  phone[Owner or guest, any browser] -->|HTTPS| cf[Cloudflare: login by email code]
  cf -->|tunnel| server
  window[Laptop window] --> team
  subgraph laptop ["The owner's MacBook or server"]
    server[Web server on 127.0.0.1] --> team[Team engine]
    team -->|"owner's messages"| full["Project's team sandbox"]
    team -->|"guests' messages"| safe["Project's guest sandbox"]
    team --> files[(Projects, chats, memory, users)]
  end
```

- **The server runs inside AI Desktop.** Two programs writing the same chat files would damage them, so the window and the web share one `TeamApp`. The engine and the server do not import Electron, so a Linux server stays possible.
- **One page, two connections.** The page talks only to `window.team` and `window.desktop`. In the window that stays the preload script; in a browser a small script offers the same functions over HTTP, with one connection that stays open for live changes. [tech/web.md](tech/web.md) says how.
- **Files, no database.** Users are a YAML file like the rest.

### Sandboxes

[Docker Sandboxes](https://docs.docker.com/ai/sandboxes/) (`sbx`): each is a small virtual machine. AI Desktop, the chats and the users stay outside.

| Per project | Team sandbox | Guest sandbox, only when it has guests |
| --- | --- | --- |
| Files | The project folder | A read-only copy of the committed code |
| Logins | This project's GitHub; AI logins added from outside | None; the AI key is added from outside |
| Internet | Sites allowed for the project | Only the AI provider |
| Start size (our estimate) | 4 cores, 8 GB | 2 cores, 2 GB |

- Needs macOS 14 on Apple silicon, or Ubuntu 24.04 with KVM. Many cheap virtual servers have no KVM.
- Without limits one sandbox may take half the memory, so AI Desktop always sets them.
- **Set up with the project.** Creating a project asks what it needs, with defaults read from the repository: languages and tools, a database, allowed sites, CPU and memory. The owner may accept the defaults and change them later. Building runs in the background with its progress shown; the chat can be read meanwhile, and work starts when it is ready. The choices are kept as a file, so the sandbox can be rebuilt; nobody has to write a Dockerfile.
- **Runs only when used.** Nothing starts with the computer or with AI Desktop. The first work in a project starts its sandbox; it stops after 15 minutes with no run, no open preview and no other use. A stopped one keeps its installed tools and data and uses disk only. A project can be set to keep running. When memory is short, a new one waits, or an idle one is stopped first.
- **Database: its own, or the one on the computer.** Its own runs inside the sandbox and is the default. For the one on the computer, only that address and port is opened, with a database and user made for the project; never the administrator login, since that would open every project's data. Guests' sandboxes get neither.
- **Trial before building on it,** on the MacBook with an empty project: live replies come through; the team tools reach AI Desktop from inside; each CLI's subscription login works, and whether an agent can read it; stopping ends the run; how long a stopped one takes to start; whether it can reach a database on the computer. If one fails: ordinary containers, with the key proxy and internet rules built by us.

## 5. Login

1. **Cloudflare Access:** the user types their email and gets a one-time code. The app stores no passwords. The free plan covers 50 users.
2. **The app checks again** on every request: signature, issuer, audience and expiry of Cloudflare's token, then its own user list.
3. An invite takes two steps: in the app, and in Cloudflare's allowed list. The app shows what to add. Removing a guest in the app works at once and closes their open pages.
4. The server listens on 127.0.0.1 only, checks `Host` and `Origin`, is off by default, and does not start for the web address without the Access settings. At its own address on the computer it works without Cloudflare, with a key that only the app's own link has.
5. The server has a list of what each kind of user may ask for; everything else is refused. A guest's page is sent only what a guest may see: hiding it on the screen is not enough.

| | Guest | Owner on the web | Laptop window |
| --- | --- | --- | --- |
| Shared channel: read, write, talk to agents | Own projects | Yes | Yes |
| Feature and private chats, stop, team commands | | Yes | Yes |
| Approve, invite, remove | | Yes | Yes |
| Roles, models, skills, AI accounts, terminal, new projects, deleting | | | Yes |

## 6. A guest talks to an agent

The owner's agents have all permissions inside their project's team sandbox, and its logins. A guest's text must never reach one of those directly: "never show a credential" as an instruction can be talked around, and even a read-only run today can open files outside the project.

**1. Questions: answered directly.** The agent runs in the project's guest sandbox, which has:
- a fresh copy of what is committed in the project's repository, read-only; so no `.env` or other ignored file;
- the role's skill, the shared channel and notes marked as shared; not the internal chats or `.AI/` memory;
- no GitHub login, no server access, no AI key: the sandbox's proxy outside adds the key;
- no internet except that proxy.

It cannot show a credential, because it has none.

**2. Work: the owner approves.** When a guest asks for a change, the agent writes the request as a card: what, why and what it touches. The owner edits, approves or refuses it, on the phone too. Approved, it becomes the owner's own request to the full team in a feature chat. The result is posted in the shared channel after the owner releases it.

**3. A last filter.** Before anything is posted in a shared channel, known secrets (the app's keys, values from `.env` files, usual token shapes) are replaced with `[hidden]` and the owner is told. This is a safety net: it cannot catch a secret that was reworded or encoded.

**When someone pastes a credential** in the chat, it is hidden at once, not sent to an agent, and the person is told to send it another way. Secrets a customer must give go into a form that only stores them; showing them again is not possible.

**AI account for guests.** Questions a guest asks run on an API key through OpenCode, not on the owner's subscriptions (section 9), with a daily limit per project.

## 7. Phases

### Phase 1: the owner on phone and web

| Step (one pull request each) | Done when |
| --- | --- |
| 1. **Separate viewers.** The open project, feature and private chat belong to each viewer; a message says which chat it is for and who wrote it. Built: `src/main/team/viewer.ts` | Two viewers open different features and private chats; each message reaches the right one; old chats open unchanged |
| 2. **Server and login.** Built: `src/main/web/` | The page works in a browser on the computer in test mode; requests without a valid login or right are refused in tests |
| 3. **Phone layout.** One column, panels slide over the chat. Built: [tech/web.md](tech/web.md) | Reading, sending, answering, reacting, threads, stopping and commands work at 375 px width, checked in a browser |
| 4. **Security review, then online.** Reviewed; what is left: [tech/web.md](tech/web.md#before-it-goes-online). Staying awake and opening at sign-in are built, as settings | The owner uses it on a phone over mobile data; requests that skip Cloudflare are refused |
| 5. **Team sandbox per project,** after the trial in section 4 | From inside one project, a test cannot read another project or the rest of the machine; the team works as before |
| 6. **Looking back** (section 8). Built for Claude and Codex roles: [tech/look-back.md](tech/look-back.md) | A real agent finds a fact that is outside its context |

### Phase 2: guests

| Step | Done when |
| --- | --- |
| 1. **Shared channel, invite, remove, names** | A guest sees only the shared channel of their projects; tests ask for everything else and are refused |
| 2. **Request cards and release** | A guest's request reaches the full team only after approval |
| 3. **Guest sandbox, daily limit** | From inside, a test cannot read the machine, another project, a key or the internet |
| 4. **Filter and secret form** | Known secrets do not appear in a shared channel |
| 5. **Penetration test** with a guest login | Nothing serious open; only then the first real guest |

After step 2 a guest can already talk with the owner and send requests; agents answer guests directly from step 3.

### Phase 3: later

Mobile apps, alerts, a Linux server, enforced approval for production credentials inside the owner's own team.

## 8. Memory and looking back

Already there: each role keeps its own memory in the project's `.AI/{role}/`, and its session is compacted automatically.

New:
- **`team_search`**: words in; at most 20 short results out, newest first: chat, message number, author, date and a line around the match.
- **`team_read`**: a message number in; that message and its neighbours out, up to about 2,000 characters, cut between messages where possible.
- The memory log gets a `## Look up` heading: keywords with the chat and message number, so an agent remembers where to look and not the whole talk.
- Both return only the agent's own project, without other roles' private chats. A run for a guest gets the shared channel only.

## 9. Risks

| Risk | Answer |
| --- | --- |
| A guest talks an agent into showing a credential or running something | Section 6: the agent they reach has neither credentials nor a way out |
| An approved request hides instructions for the agents | The owner reads and edits it first. The same risk exists today with text in Issues and web pages |
| **AI plans may not serve customers.** Anthropic's [Claude Code page](https://code.claude.com/docs/en/legal-and-compliance) does not allow passing users' requests through plan logins; OpenAI's [Services Agreement](https://openai.com/policies/services-agreement/) bars leasing accounts; Google forbids sharing ([research.md](research.md) section 1) | Guests' questions use an API key. Work the owner reviewed and ordered is the owner's own use of their plan; this is our reading, not a provider's answer. Unattended runs on a plan stay unclear |
| Someone gets into the owner's email | Turn on two-step login for it; the laptop window can end every web login |
| The sandbox cannot start | Guests get no direct answers, only cards; nothing falls back to a run outside a sandbox |
| The laptop sleeps, restarts or loses its connection | Accepted for now; a server later |
