---
title: Web access
summary: The team in a browser: the server inside the app, its two doors, what a page may ask for, live changes, the phone layout, the Settings switch, staying awake and opening at sign-in
owner: dev
feature: web
updated: 2026-12-30
code: src/main/web/server.ts, src/main/web/calls.ts, src/main/web/access.ts, src/main/web/switch.ts, src/main/computer.ts, src/renderer/web.ts, src/renderer/style.css, src/renderer/team.ts, src/main/main.ts, src/main/team/ipc.ts
---

# Web access

Why, and what comes next: [../plan-server.md](../plan-server.md). Off until **Settings > General > Web access > Turn on**.

## Files

- `src/main/web/switch.ts:WebSwitch`: the switch, `web.yaml`, and why it could not start.
- `src/main/web/server.ts:WebServer`: HTTP on `127.0.0.1` only; checks every request, gives the page's files, runs calls, sends changes. No Electron import.
- `src/main/web/calls.ts:OWNER_CALLS`: the only functions a page may ask for.
- `src/main/web/access.ts:Access`: checks Cloudflare Access's signed token.
- `src/main/computer.ts:Computer`: keeps the computer awake, and opens the app at sign-in. No Electron import; `main.ts:thisComputer` gives it the real system.
- `src/renderer/web.ts`: loaded in a browser only; offers `window.team` and `window.desktop` over HTTP in place of the preload script.

## How it works

**One page.** The server gives out the built `dist/renderer`, read once at start. In `index.html` it takes out the window's CSP (which forbids every connection), adds `web.js` before the other scripts, and sends its own CSP as a header. `web.js` puts the class `web` on the page; `onWeb` and `.web` rules hide what only the window can do.

**Two doors**, told apart by the `Host` header; any other host gets 421:

| | `127.0.0.1:{port}` | The web address |
| --- | --- | --- |
| Opens with | A random key, new at each start, in the link **Open in browser** opens. It is after the `#`, so it is not sent in an address or logged; the tab keeps it in `sessionStorage` and sends it as `X-Key` | Cloudflare's token in `Cf-Access-Jwt-Assertion` |
| Without it | The page's files, nothing else | Nothing |

The address is never `localhost`: that name can also lead to `::1`, where another program can wait on the same port and be given the key (tried: it was).

There is no cookie of our own. A POST needs our own page's `Origin`.

**Token check** (`Access.check`): RS256 only, a key Cloudflare publishes for the team, issuer, audience, `exp`, `nbf`, and the owner's email. Keys are read each hour, at most once a minute for an unknown one, and refused when they are a day old.

**Calls.** `POST /call/{name}` with a JSON list of arguments (at most 256 KB) answers `{result}` or `{error}`. `X-Page` is a number the page makes and keeps in `sessionStorage`; each one is a `Viewer`, so after a reload or a sleep the same chat is open. A viewer without a connection is forgotten after 12 hours, or when there are 50. `send` must say which chat it is for.

**Changes.** `POST /events` stays open and sends `changed`, `ran` and `live` as `data:` lines, with a comment every 25 seconds because Cloudflare ends a silent connection after 100. It ends when the token does. A page that is 1 MB behind is cut off, and one page keeps at most 4 connections. End a connection only with `WebServer.cut`: a write after the end is an error nobody catches, and it would stop the app. The page connects again after 3 seconds, or when it becomes visible.

**A role that needs a documents folder** asks in a dialog of the window. While a browser page is open and the window is not in front, or there is no window, it gets the usual folder without asking (`ipc.ts:askCreate`).

**Links** in a chat or document open in a new tab, so a hostile one cannot take the place of the chat.

## Phone layout

At most 860 px wide (`style.css`, and `narrow` in `renderer.ts`; keep the two the same) the page is one column with a bar above it: Projects, Roles, Thread. The app's window is at least 900 px, so it never gets there; `pnpm smoke:team` checks it.

- **One panel at a time** slides over the chat (`setProjects`, `setRight`). Meanwhile the chat is `inert`, and a press beside the panel closes it (`coverChat`). Opening another chat puts the panels away; with no chat open, Projects shows. What is open here is not remembered for the wide layout.
- **Fingers** (`hover: none`, `touch`): reactions and "Reply in thread" are always visible, and Enter starts a new line, so the button sends.
- **In any browser** a feature has a ⋯ button with the right-click menu.
- **A question in a thread** does not open the thread over what you are writing; the line above the message box says it.
- **Documents**: the list or the document (`showDocList`).
- **Keyboard**: Android makes the page smaller (`interactive-widget`); for an iPhone `web.ts` sets the height it can see (`--seen`). Not tried on a real phone.

## This computer

Two boxes on the same Settings page, both off at first and only in the app's window:

- **Keep this computer awake** holds Electron's `prevent-app-suspension` while the app is open, also on battery. The screen may turn off, and closing a laptop's lid still puts it to sleep.
- **Open AI Desktop when I sign in.** Windows: its own list; the box also shows it as off when you switched it off in Task Manager. macOS: a file, `~/Library/LaunchAgents/com.pichpatch.ai-desktop.plist`, because Electron can register only an installed app there and not one run with `pnpm start`; switching it off in System Settings does not show here. Not offered on Linux.
- The entry names the program. When that has moved (an update of Electron does that), the next start by hand writes it again.
- It starts the build that is there: after `git pull`, build again.
- **One copy.** A second start shows the window that is open and ends, on macOS too (`main.ts:only`). So quit the app before `pnpm start` shows a new build.

After a restart nobody has signed in yet, so the app is not open and the team cannot be reached until somebody signs in at the computer.

## Before it goes online

The code was reviewed on 2026-12-30 by a second reader and by attacks on a running copy; what was found is fixed and tested. Still to do, with the real tunnel:

1. Point the tunnel at `http://127.0.0.1:{port}`, never at `localhost`.
2. In Cloudflare Access: one application for exactly this address, only the owner's email, a short session, and no bypass rule.
3. Fill in `host` and `access` in `web.yaml`, then check from a phone on mobile data: no login shows nothing, another email is refused, the owner gets in and replies arrive live.
4. Check that ending the session at Cloudflare also ends an open page. The app itself closes it only when the token expires; turning Web access off closes every page at once.

Anyone who gets in as the owner can tell the agents what to do, and they work with full rights on the computer until each project has its sandbox. So protect that email account with two-step login.

## Data

`~/.ai-desktop/web.yaml`, mode 0600:

| Key | Meaning |
| --- | --- |
| `on` | The switch, remembered |
| `port` | 4780 when absent |
| `host` | The web address, for example `ai.example.com` |
| `access` | `domain` (`team.cloudflareaccess.com`), `audience` (the application's AUD tag), `owner` (email). Incomplete: the web address stays closed and Settings says so |

`~/.ai-desktop/computer.yaml`, mode 0600: `awake` and `signIn`, what you chose under **This computer**.

`host` and `access` have no form yet: going online comes after the security review (plan, phase 1 step 4).

## Tests

- `test/web-access.test.ts`: forged, changed, ended and foreign tokens; key changes.
- `test/web-server.test.ts`: who is refused, every function outside the list, files, two pages, the switch.
- `pnpm smoke:team`: the switch in the real app, the key, and that nothing answers after it is off.
- `test/computer.test.ts`: both boxes with a stand-in system, the macOS file, a program that moved. `pnpm smoke:team` presses them; it changes nothing on your computer. macOS itself: not tried yet.
- The page in a browser: by hand, at 375 x 812, 812 x 375 and 1280 x 800: sending, answering, reacting, threads, private chat, Stop, a command, documents.

## Known gaps

- Duplicating a browser tab copies its number, so the two tabs show the same chat.
- After AI Desktop restarts, a tab on this computer needs a new link, and a page starts with no chat open.
- Never tried with a real Cloudflare tunnel.
