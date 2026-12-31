// The Team view: projects and sessions, the chat, and each role's models. A plain script after
// renderer.js, whose helpers it uses. Everything from the main process is shown as text.
declare const team: TeamApi;

// Every function here is checked by `pnpm smoke:team` or by hand.

const CLAUDE_NAMES = ["claude-fable-5-2", "claude-sonnet-5-5", "claude-opus-5-6", "claude-haiku-5-5"];
const GPT_NAMES = ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6-luna"];

/**
 * The six places a model comes from, as the AI select names them. `prefix` is what every model
 * name of an OpenCode source starts with; the main process refuses any other (validChoice).
 */
const SOURCES: Record<string, { cli: AgentCli; prefix: string; names: string[] }> = {
  claude: { cli: "claude", prefix: "", names: CLAUDE_NAMES },
  codex: { cli: "codex", prefix: "", names: GPT_NAMES },
  "opencode-go": {
    cli: "opencode",
    prefix: "opencode-go/",
    names: ["deepseek-v4.1-flash", "hy4-flash", "minimax-m3.1-flash", "mimo-v2.6-flash", "glm-5.3-flash"].map((name) => `opencode-go/${name}`),
  },
  "opencode-claude": { cli: "opencode", prefix: "anthropic/", names: CLAUDE_NAMES.map((name) => `anthropic/${name}`) },
  "opencode-openai": { cli: "opencode", prefix: "openai/", names: GPT_NAMES.map((name) => `openai/${name}`) },
  // The other models of your plan are asked for when agy is chosen (suggestModels).
  agy: { cli: "agy", prefix: "", names: ["gemini-4-hydrogen", "gemini-helium"] },
};

/** A primary agent and at most three fallbacks; the same as MAX_MODELS in src/main/team/roles.ts. */
const MAX_AGENTS = 4;

/** What a place in a role's list is called. */
const place = (n: number): string => (n === 0 ? "Primary" : `Fallback ${n}`);

// The role a message with no @role goes to; the same as LEAD in src/main/team/roles.ts.
const LEAD_ROLE = "design";

let teamView: TeamView | undefined;
let editing = "";
let dragged = -1;

const chatBox = byId("chat");
const barBox = byId("bar");
const message = byId<HTMLTextAreaElement>("message");
const threadList = byId("thread-messages");
const threadBox = byId<HTMLTextAreaElement>("thread-message");
const projectForm = byId<HTMLFormElement>("project-form");
const projectPath = byId("project-path");
/** A model without what the window added to it, for saving. */
const keep = ({ cli, model, effort, account }: ModelChoice): ModelChoice => ({ cli, model, effort, ...(account ? { account } : {}) });

/** Runs a team request and shows why it failed. */
async function request(run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (error) {
    alert(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(error));
  }
}

/**
 * Shows the chat or one page of Settings in the centre; the side panels stay. Leaving unsaved
 * command changes asks first.
 */
function showView(name: "team" | "docs" | "tutorial" | "commands" | "clis" | "settings"): void {
  const leaving = !byId("page-settings").hidden && !byId("view-commands").hidden && name !== "commands";
  if (leaving && !mayLeaveCommand()) return;
  // Changes you chose to leave are dropped.
  if (leaving) commandText.value = savedText;
  if (name === "commands") void loadCommandFiles();
  if (name === "settings") void drawSettings();
  byId("page-chat").hidden = name !== "team";
  byId("page-docs").hidden = name !== "docs";
  byId("page-tutorial").hidden = name !== "tutorial";
  const plain = name === "team" || name === "docs" || name === "tutorial";
  byId("page-settings").hidden = plain;
  byId("tab-settings").setAttribute("aria-pressed", String(!plain));
  byId("tab-tutorial").setAttribute("aria-pressed", String(name === "tutorial"));
  if (name === "tutorial") tutorialHooks.redraw();
  if (plain) return;
  for (const [view, tab] of [["settings", "general"], ["commands", "commands"], ["clis", "clis"]]) {
    byId(`view-${view}`).hidden = view !== name;
    byId(`tab-${tab}`).setAttribute("aria-pressed", String(view === name));
  }
}

/**
 * What the tutorial gives this file. tutorial.js loads after it, as a module, and fills these in:
 * `start` begins a tour, `redraw` draws the cards again, `running` says a tour is on.
 */
const tutorialHooks: { start(id: string): void; redraw(): void; running(): boolean } = { start() {}, redraw() {}, running: () => false };

/** Names a control for the tutorial's steps (docs/tech/tutorial.md lists the names). */
const tutorialTarget = (node: Element, name: string): void => node.setAttribute("data-tutorial-target", name);

/** Gives `name` to the first control that fits in `box`, or in `within` when given (none without it), and takes it from any other. */
function tutorialFirst(box: HTMLElement, selector: string, name: string, ...within: (HTMLElement | undefined)[]): void {
  const first = within.length ? (within[0]?.querySelector(selector) ?? null) : box.querySelector(selector);
  for (const old of box.querySelectorAll(`[data-tutorial-target="${name}"]`)) if (old !== first) old.removeAttribute("data-tutorial-target");
  if (first) tutorialTarget(first, name);
}

// The session id of a project's own chat; the same as PROJECT_CHAT in src/main/team/store.ts.
const PROJECT_CHAT = "project";

/** What a chat shows as: the project chat, or your name for a feature, else its number. */
const featureName = (project: ProjectView, session: string): string =>
  session === PROJECT_CHAT ? "project chat" : project.titles[session] || session.replace("session-", "Feature ");

/** Opens a project's chat or a feature's, and shows the chat page. */
function openChannel(project: string, session: string): Promise<void> {
  showView("team");
  if (narrow.matches) setProjects(false);
  return request(() => team.openSession(project, session));
}

/** Closes the right-click menu, if one is open. */
function closeMenu(): void {
  document.querySelector(".menu")?.remove();
}

/** The right-click menu of a feature, at the pointer and kept inside the window. */
function featureMenu(event: MouseEvent, project: ProjectView, session: string, row: HTMLElement): void {
  event.preventDefault();
  closeMenu();
  const name = featureName(project, session);
  const menu = element("div", "menu");
  menu.setAttribute("role", "menu");
  const item = (label: string, run: () => void): void => {
    const entry = button(label, () => {
      closeMenu();
      run();
    });
    entry.setAttribute("role", "menuitem");
    menu.append(entry);
  };
  item("Rename", () => renameFeature(project, session, row));
  item("Fork", () => void request(() => team.forkSession(project.id, session)));
  if (!onWeb) item("Delete", () => {
    const text = `Delete "${name}" of ${project.name}?\n\nIts conversation, models and the app's other files for it are removed and cannot be brought back. Your repository, its .AI files, GitHub and the CLIs' own transcripts are not touched.`;
    if (confirm(text)) void request(() => team.deleteSession(project.id, session));
  });
  document.body.append(menu);
  menu.style.left = `${Math.min(event.clientX, window.innerWidth - menu.offsetWidth - 4)}px`;
  menu.style.top = `${Math.min(event.clientY, window.innerHeight - menu.offsetHeight - 4)}px`;
  (menu.firstElementChild as HTMLElement).focus();
}
document.addEventListener("click", closeMenu);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeMenu();
});
window.addEventListener("blur", closeMenu);

/** Puts a name box in place of a feature's row: Enter saves, Escape or leaving the box keeps the old name. */
function renameFeature(project: ProjectView, session: string, row: HTMLElement): void {
  const box = document.createElement("input");
  box.className = "feature-rename";
  box.maxLength = 60;
  box.value = project.titles[session] ?? "";
  box.placeholder = session.replace("session-", "Feature ");
  box.setAttribute("aria-label", "Feature name");
  let done = false;
  const finish = (save: boolean): void => {
    if (done) return;
    done = true;
    if (save) void request(() => team.renameSession(project.id, session, box.value));
    box.replaceWith(row);
    if (teamView) drawProjects(teamView);
  };
  box.addEventListener("keydown", (event) => {
    if (event.key === "Enter") finish(true);
    if (event.key === "Escape") finish(false);
  });
  box.addEventListener("blur", () => finish(false));
  row.replaceWith(box);
  box.focus();
}

/** The project list: each project's name with "+" beside it, then its features one per row. */
function drawProjects(view: TeamView): void {
  // A name being typed must survive the redraws that runs cause.
  if (document.querySelector(".feature-rename")) return;
  // The tutorial points at one project's controls: the open chat's, else the first.
  const pointed = view.projects.find((p) => p.id === view.open?.project) ?? view.projects[0];
  byId("projects").replaceChildren(
    ...view.projects.map((project) => {
      const row = element("li", "");
      const head = element("div", "project-head");
      const name = element("div", "project-name", project.name);
      name.title = project.directory;
      const add = button("+", () => void request(() => team.createSession(project.id)));
      add.title = "New feature";
      add.setAttribute("aria-label", `New feature in ${project.name}`);
      head.append(name, add);
      const shared = element("div", "project-channels");
      const chat = button("project chat", () => void openChannel(project.id, PROJECT_CHAT));
      chat.className = "channel";
      chat.title = "About the project and its documents; every role reads it";
      chat.setAttribute("aria-current", String(view.open?.project === project.id && view.open.session === PROJECT_CHAT));
      const docs = button("▤ Documents", () => void openChannel(project.id, PROJECT_CHAT).then(() => openDocs()));
      docs.title = "Every markdown document of the project";
      shared.append(chat, docs);
      if (project === pointed) {
        tutorialTarget(add, "new-feature");
        tutorialTarget(docs, "documents");
      }
      const sessions = element("div", "sessions");
      for (const session of project.sessions) {
        const open = button(featureName(project, session), () => void openChannel(project.id, session));
        open.className = "channel";
        open.title = `Right-click to rename${onWeb ? " or fork" : ", fork or delete"}`;
        open.setAttribute("aria-current", String(view.open?.project === project.id && view.open.session === session));
        open.addEventListener("contextmenu", (event) => featureMenu(event, project, session, open));
        if (!onWeb) {
          sessions.append(open);
          continue;
        }
        // A phone has no right-click.
        const more = button("⋯", () => {});
        more.className = "more";
        more.setAttribute("aria-label", `Rename or fork ${featureName(project, session)}`);
        more.addEventListener("click", (event) => {
          // The click would close the menu it opens.
          event.stopPropagation();
          featureMenu(event, project, session, open);
        });
        const line = element("div", "feature");
        line.append(open, more);
        sessions.append(line);
      }
      if (project === pointed) {
        const feature = sessions.querySelector('[aria-current="true"]') ?? sessions.firstElementChild;
        if (feature) tutorialTarget(feature, "feature-row");
      }
      row.append(head, shared, sessions);
      return row;
    }),
  );
}

/** A time of day, with the date when it is not today. */
function timeText(at: string | number): string {
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return "";
  const today = when.toDateString() === new Date().toDateString();
  return when.toLocaleString([], { ...(today ? {} : { day: "numeric", month: "short" }), hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

/** 950, 12.3k, 1.2M. */
const count = (n: number): string => (n < 1000 ? String(n) : n < 999_950 ? `${(n / 1000).toFixed(1)}k` : `${(n / 1_000_000).toFixed(1)}M`);

/** "R:12.3k / W:850": tokens read and written. */
function tokenText(tokens: TokenUse): HTMLElement {
  const node = element("span", "tokens", `R:${count(tokens.read)} / W:${count(tokens.write)}`);
  node.title = `${tokens.read.toLocaleString("en-US")} tokens read (cached included), ${tokens.write.toLocaleString("en-US")} written`;
  return node;
}

// The thread the right panel shows, and the older one you picked; with none picked it follows the latest.
let openedThread: number | undefined;
let pickedThread: number | undefined;
// The thread to show after the chat is drawn, and the question you were last moved to.
let showThread: number | undefined;
let chatShown = "";
let askShown = "";
/** Your reactions and the roles' on a message, a button to add one, and "Reply in thread". */
function reactionRow(entry: ChatEntry, index: number): HTMLElement {
  const row = element("div", "reactions");
  const react = (name: string) => void request(() => team.react(index, name));
  for (const [name, by] of Object.entries(entry.reactions ?? {})) {
    const chip = button(`${EMOJI_GLYPHS.get(name) ?? name} ${by.join(", ")}`, () => react(name));
    chip.title = `:${name}: from ${by.join(", ")}`;
    chip.setAttribute("aria-pressed", String(by.includes("you")));
    row.append(chip);
  }
  const picker = element("span", "picker");
  picker.hidden = true;
  for (const [name, glyph] of EMOJI_GLYPHS) {
    const pick = button(glyph, () => react(name));
    pick.title = `:${name}:`;
    picker.append(pick);
  }
  const add = button("☺+", () => (picker.hidden = !picker.hidden));
  add.className = "add-reaction";
  add.title = "Add a reaction";
  row.append(add, picker);
  if (entry.thread === undefined && !entry.dm) {
    const reply = button("Reply in thread", () => {
      openThread(index);
      threadBox.focus();
    });
    reply.className = "reply";
    row.append(reply);
  }
  return row;
}

function chatEntry(entry: ChatEntry, index: number): HTMLElement {
  const kind = entry.kind === "notice" ? "notice" : entry.from === "you" ? "you" : "agent";
  const node = element("div", `entry ${kind}`);
  if (entry.thread !== undefined) node.classList.add("in-thread");
  node.dataset.entry = String(index);
  const time = element("time", "time", timeText(entry.at));
  if (kind === "notice") {
    const line = element("span", "text");
    line.append(linked(entry.text));
    node.append(time, line);
    return node;
  }
  const who = element("div", "who", entry.model ? `${entry.from} · ${entry.model}` : (entry.by ?? entry.from));
  if (entry.api) who.append(element("span", "badge", " [api]"));
  who.append(time);
  const text = element("div", "text");
  text.append(renderMarkdown(entry.text));
  node.append(who, text);
  if (entry.tokens) node.append(tokenText(entry.tokens));
  node.append(reactionRow(entry, index));
  return node;
}

/** In a role's private chat: a thread it replied in, which a click opens. */
function linkEntry(link: ThreadLink, project: ProjectView): HTMLElement {
  const node = element("div", "entry notice");
  const open = button(`↪ ${link.role} replied in #${featureName(project, link.session)}: ${link.title}`, () => {
    showThread = link.thread;
    void openChannel(project.id, link.session);
  });
  open.className = "thread-link";
  node.append(element("time", "time", timeText(link.at)), open);
  return node;
}

/** Which chat you are looking at, and what writing in it does. */
function drawChannelHead(view: TeamView): void {
  const open = view.open;
  byId("channel-head").hidden = !open;
  if (!open) return;
  const project = view.projects.find((p) => p.id === open.project);
  const channel = project ? `#${featureName(project, open.session)}` : "";
  byId("channel-name").textContent = open.direct ? `@ ${open.direct}` : channel;
  byId("channel-about").textContent = open.direct
    ? `Private chat: only ${open.direct} reads it. Its replies in ${channel} and the project chat are linked here.`
    : open.session === PROJECT_CHAT
      ? "The project and its documents. Every role reads it: @role must answer, the others react 👀 or reply in a thread."
      : "This feature. Every role reads it: @role must answer, the others react 👀 or reply in a thread.";
}

/** Another chat empties the thread panel; a role that asks you in a thread opens it, once. */
function followThread(view: TeamView): void {
  const open = view.open;
  const shown = JSON.stringify([open?.project, open?.session, open?.direct]);
  if (shown !== chatShown) {
    chatShown = shown;
    pickedThread = undefined;
    threadBox.value = "";
    clearThread();
    // On a phone what you picked in a panel is under it; with nothing open the projects come first.
    if (narrow.matches) {
      setRight(undefined);
      setProjects(!open);
    }
  }
  const asked = open?.askingThread === undefined || open.direct ? "" : JSON.stringify([shown, open.askingThread, open.asking]);
  // Over a chat somebody is writing in, the line above the message box says it instead.
  if (asked && asked !== askShown && !narrow.matches) openThread(open!.askingThread!);
  askShown = asked;
}

// A message keeps its node between redraws, so its diagrams and open previews stay.
let shownEntries = new Map<string, HTMLElement>();
const liveNodes = new Map<number, { node: HTMLElement; text: string }>();

/** A reply being written: its role, the dots, the seconds and the text so far. */
function liveEntry(run: LiveRun): HTMLElement {
  let shown = liveNodes.get(run.id);
  if (!shown) {
    const node = element("div", "entry agent live");
    const who = element("div", "who", `${run.role} · ${run.model}`);
    who.append(element("time", "time", timeText(run.startedAt)));
    const dots = element("span", "dots");
    dots.setAttribute("aria-hidden", "true");
    dots.append(element("i", ""), element("i", ""), element("i", ""));
    const seconds = element("span", "elapsed");
    seconds.dataset.since = String(run.startedAt);
    seconds.textContent = elapsed(run.startedAt);
    const state = element("div", "state-line");
    state.append(dots, element("span", "state-word"), seconds);
    node.append(who, element("div", "text"), state);
    liveNodes.set(run.id, (shown = { node, text: "" }));
  }
  if (shown.text !== run.text) {
    shown.text = run.text;
    shown.node.querySelector(".text")!.replaceChildren(renderMarkdown(run.text, true));
  }
  shown.node.querySelector(".state-word")!.textContent = run.text ? "writing" : "thinking";
  return shown.node;
}

/** The seconds a run has taken. */
const elapsed = (since: number): string => `${Math.max(0, Math.floor((Date.now() - since) / 1000))}s`;

const atChatEnd = (): boolean => chatBox.scrollHeight - chatBox.scrollTop - chatBox.clientHeight < 40;

/** Under a message with a thread: opens it in the right panel. */
function threadButton(root: number, replies: number, working: string[]): HTMLElement {
  const parts = [replies ? `${replies} ${replies === 1 ? "reply" : "replies"}` : "", working.length ? `${working.join(", ")} working` : ""];
  const open = button(`💬 ${parts.filter(Boolean).join(" · ")}`, () => openThread(root));
  open.className = "thread-count";
  open.setAttribute("aria-controls", "panel-thread");
  return open;
}

/** Shows one thread in the right panel, in place of whatever was there. */
function openThread(root: number): void {
  if (openedThread !== root) threadBox.value = "";
  openedThread = root;
  // Picking the latest one goes back to following it.
  pickedThread = root === latestThread(teamView?.open) ? undefined : root;
  setRight("thread");
  if (teamView) drawThread(teamView);
  threadList.scrollTop = threadList.scrollHeight;
}

/** The thread with the newest activity in the open chat: one being answered, else the last reply's. */
function latestThread(open: TeamView["open"]): number | undefined {
  if (!open || open.direct) return undefined;
  const running = (open.live ?? []).flatMap((run) => (run.dm || run.thread === undefined ? [] : [run.thread]));
  if (running.length) return Math.max(...running);
  return [...open.chat].reverse().find((entry) => entry.thread !== undefined && !entry.dm && entry.kind !== "notice")?.thread;
}

/** There is no thread to show: the Thread panel stays where it is, empty. */
function clearThread(): void {
  openedThread = undefined;
  threadNodes = new Map();
  threadList.replaceChildren();
  byId("thread-form").hidden = true;
}

let threadNodes = new Map<string, HTMLElement>();

/** The right panel's thread: its message, the replies and what is being written. */
function drawThread(view: TeamView): void {
  const open = view.open;
  // A reply you are writing keeps its thread, so it is not sent into a newer one.
  const root = threadBox.value.trim() && openedThread !== undefined ? openedThread : (pickedThread ?? latestThread(open));
  const moved = root !== openedThread;
  openedThread = root;
  if (openedThread === undefined || !open?.chat[openedThread]) return clearThread();
  byId("thread-form").hidden = false;
  const atEnd = threadList.scrollHeight - threadList.scrollTop - threadList.clientHeight < 40;
  const kept = new Map<string, HTMLElement>();
  const entries = open.chat
    .map((entry, i) => ({ entry, i }))
    .filter(({ entry, i }) => i === openedThread || (entry.thread === openedThread && !entry.dm))
    .map(({ entry, i }) => {
      const key = JSON.stringify([open.project, open.session, i, entry, new Date().toDateString()]);
      const made = threadNodes.get(key) ?? chatEntry(entry, i);
      kept.set(key, made);
      return made;
    });
  for (const run of open.live ?? []) {
    if (run.dm || run.thread !== openedThread) continue;
    const made = liveEntry(run);
    made.classList.add("in-thread");
    entries.push(made);
  }
  threadNodes = kept;
  const wanted = new Set<Element>(entries);
  for (const old of [...threadList.children]) if (!wanted.has(old)) old.remove();
  entries.forEach((entry, i) => {
    if (threadList.children[i] !== entry) threadList.insertBefore(entry, threadList.children[i] ?? null);
  });
  tutorialFirst(threadList, ".entry.agent > .tokens", "reply-tokens");
  if (atEnd || moved) threadList.scrollTop = threadList.scrollHeight;
}

// With no chat open: what to do, and the tutorial's tour of it. One node, so redraws leave it and its focus alone.
const firstRunNotice = element("div", "entry notice first-run");
firstRunNotice.dataset.testid = "tutorial-first-run";
firstRunNotice.append(element("span", "", onWeb ? "Open a feature on the left." : "Create a project, or open a feature on the left."));
if (!onWeb) firstRunNotice.append(button("Show me how", () => tutorialHooks.start("project")));

/** The chat, keeping the reader's place unless they are at the end. */
function drawChat(view: TeamView): void {
  const atEnd = atChatEnd();
  const kept = new Map<string, HTMLElement>();
  const open = view.open;
  const chat = open?.chat ?? [];
  const only = open?.direct;
  // A private chat has what was said in it; the open chat has everything else.
  const mine = (entry: ChatEntry) =>
    entry.dm
      ? entry.dm === only
      : !only ||
        (!entry.channel && entry.thread === undefined && (entry.from === only || !!entry.to?.includes(only))) ||
        (entry.kind === "notice" && new RegExp(`(^|[^a-z-])${only}($|[^a-z-])`).test(entry.text));
  const node = (entry: ChatEntry, i: number): HTMLElement => {
    const key = JSON.stringify([open!.project, open!.session, i, entry, new Date().toDateString()]);
    const made = shownEntries.get(key) ?? chatEntry(entry, i);
    kept.set(key, made);
    return made;
  };
  const runs = (open?.live ?? []).filter((run) => (only ? run.dm === only || (run.role === only && run.thread === undefined) : !run.dm));
  for (const id of liveNodes.keys()) if (!runs.some((run) => run.id === id)) liveNodes.delete(id);
  const live = (run: LiveRun): HTMLElement => {
    const made = liveEntry(run);
    made.classList.toggle("in-thread", run.thread !== undefined);
    return made;
  };

  const entries: HTMLElement[] = [];
  // The first message that has a reply: the tutorial's "Answers are in a thread" points at it.
  let answered: HTMLElement | undefined;
  const shown = chat.map((entry, i) => ({ entry, i })).filter(({ entry }) => mine(entry));
  if (only) {
    const project = view.projects.find((p) => p.id === open!.project)!;
    const links = (open!.links ?? []).filter((link) => link.role === only);
    const all = [
      ...shown.map(({ entry, i }) => ({ at: entry.at, make: () => node(entry, i) })),
      ...links.map((link) => ({
        at: link.at,
        make: () => {
          const key = JSON.stringify([open!.project, link, project.titles[link.session], new Date().toDateString()]);
          const made = shownEntries.get(key) ?? linkEntry(link, project);
          kept.set(key, made);
          return made;
        },
      })),
    ];
    entries.push(...all.sort((a, b) => a.at.localeCompare(b.at)).map((item) => item.make()), ...runs.map(live));
  } else {
    // Each message, then its thread.
    const roots = new Set(shown.filter(({ entry }) => entry.thread === undefined).map(({ i }) => i));
    for (const { entry, i } of shown) {
      if (entry.thread !== undefined && roots.has(entry.thread)) continue;
      const made = node(entry, i);
      entries.push(made);
      const count = shown.filter((r) => r.entry.thread === i && r.entry.kind !== "notice").length;
      if (count) answered ??= made;
      const working = runs.filter((run) => run.thread === i).map((run) => run.role);
      if (count || working.length) {
        const made = JSON.stringify([open!.project, open!.session, "thread", i, count, working]);
        const link = shownEntries.get(made) ?? threadButton(i, count, working);
        kept.set(made, link);
        entries.push(link);
      }
    }
    entries.push(...runs.filter((run) => run.thread === undefined || !roots.has(run.thread)).map(live));
  }
  shownEntries = kept;
  if (!open) entries.push(view.sessionError ? element("div", "entry notice", view.sessionError) : firstRunNotice);
  // Nodes that stay are not moved: moving one reloads its preview frame.
  const wanted = new Set<Element>(entries);
  for (const old of [...chatBox.children]) if (!wanted.has(old)) old.remove();
  entries.forEach((entry, i) => {
    if (chatBox.children[i] !== entry) chatBox.insertBefore(entry, chatBox.children[i] ?? null);
  });
  tutorialFirst(chatBox, ".reactions .reply", "reply-in-thread", answered);
  const target = showThread === undefined || only ? null : chatBox.querySelector(`[data-entry="${showThread}"]`);
  if (target) {
    const root = showThread!;
    showThread = undefined;
    openThread(root);
    target.scrollIntoView({ block: "start" });
  } else if (atEnd) chatBox.scrollTop = chatBox.scrollHeight;
}

// Text arrives often: only the reply being written is drawn again.
team.onLive((runs) => {
  const atEnd = atChatEnd();
  for (const run of runs) if (liveNodes.has(run.id)) liveEntry(run);
  if (atEnd) chatBox.scrollTop = chatBox.scrollHeight;
  if (openedThread !== undefined && runs.some((run) => run.thread === openedThread)) threadList.scrollTop = threadList.scrollHeight;
});

/** The line above the message box: what is running, or what waits for you. */
function drawBar(view: TeamView): void {
  const { running = [], queued = 0, command } = view.open ?? {};
  // A paused command shows Resume above; its cut call needs no second button.
  const waiting = command?.status === "paused" && view.open?.waiting?.msg === command.msg ? undefined : view.open?.waiting;
  const parts: HTMLElement[] = [];
  const act = (label: string, action: TeamAction) => button(label, () => void request(() => team.act(action)));
  if (running.length) {
    for (const run of running) {
      const model = `${run.model.cli} · ${run.model.model}${run.api ? " [api]" : ""}`;
      const line = element("span", "run");
      const press = (label: string, action: TeamAction) => button(label, () => void request(() => team.act(action, run.role)));
      const models = button("Models", () => edit(run.role));
      models.className = "models";
      line.append(element("span", "", `${run.role} is working · ${model}`), models, press("Stop", "stop"));
      if (run.waiting) line.append(element("span", "", `${run.waiting} waiting for ${run.role}`), press("Interrupt", "interrupt"));
      parts.push(line);
    }
    if (queued) parts.push(element("span", "", `${queued} queued`));
  } else if (waiting) {
    parts.push(element("span", "", waiting.text));
    if (waiting.kind === "interrupted" || waiting.kind === "problem") parts.push(act("Retry", "retry"));
    if (waiting.kind === "no-model") {
      parts.push(act("Try again", "try-again"), button("Change models", () => edit(waiting.role)));
    }
    parts.push(act("Stop", "stop"));
  } else if (queued) {
    // A command has the folder, or the same role of another feature is using it.
    parts.push(element("span", "", `${queued} waiting for this project folder`), act("Stop", "stop"));
  }
  const { asking, askingThread: asked, askingDm, direct } = view.open ?? {};
  // A question outside a thread is answered by the next message in the chat it was asked in.
  const askedHere = asking && asked === undefined && askingDm === direct ? asking : undefined;
  // A command takes its answer from the open chat only.
  const replyRole = direct ? undefined : command?.replyRole;
  const target = replyRole ?? askedHere ?? direct;
  message.placeholder = target
    ? "Reply to " + target
    : "Message every role, @role needs an answer, / for commands";
  if (asked !== undefined && !view.open?.direct && (openedThread !== asked || byId("panel-thread").inert)) {
    const answer = button("Reply", () => {
      openThread(asked);
      threadBox.focus();
    });
    parts.push(element("span", "", `${view.open!.asking} asked you in a thread`), answer);
  }
  if (asking && asked === undefined && !askedHere) {
    const where = askingDm ? `the private chat with ${askingDm}` : "the open chat";
    parts.push(element("span", "", `${asking} asked you in ${where}`), button("Reply", () => void request(() => team.act("talk", askingDm))));
  }
  if (replyRole) parts.push(element("span", "", "Reply to " + replyRole));
  else if (view.open?.direct) parts.push(element("span", "", `Private conversation with ${view.open.direct}`), act("Show all roles", "talk"));
  barBox.replaceChildren(...parts);
  barBox.hidden = !parts.length;
}

const ENDED: CommandStatus[] = ["done", "stopped"];
const MARKS = { done: "✓", current: "●", waiting: "○", skipped: "–" };

/** The step bar of the running command: its steps, status and what you can do. */
function drawSteps(view: TeamView): void {
  const command = view.open?.command;
  const box = byId("steps");
  box.hidden = !command;
  if (!command) return box.replaceChildren();
  const act = (label: string, action: string) => button(label, () => void request(() => team.command(action)));
  const head = element("div", "row");
  const numbers = [command.issue ? `#${command.issue}` : "", command.pr ? `PR #${command.pr}` : ""];
  head.append(element("strong", "", [`/${command.name}`, ...numbers].filter(Boolean).join(" ")));
  for (const step of command.steps) head.append(element("span", `step ${step.state}`, `${MARKS[step.state]} ${step.label}`));
  const line = element("div", "row");
  const status = command.status.replaceAll("-", " ");
  const state = command.blocked ? `${command.status === "no-model" ? status : "waiting for you"} (see below)` : status;
  line.append(element("span", "", [state, command.round, command.tokens].filter(Boolean).join(" · ")));
  for (const model of command.unavailable) line.append(element("span", "warning", `${model} not available`));
  for (const { key, yes } of command.answers) line.append(act(`${key}: ${yes ? "yes" : "no"}`, `answer:${key}`));
  if (command.why) line.append(element("span", "", command.why));
  if (command.status === "running") line.append(act("Pause", "pause"));
  if (command.status === "paused") line.append(act("Resume", "resume"));
  if (command.status === "waiting" && (command.waits === "ceiling" || (command.waits === "owner" && !command.replyRole))) line.append(act("Continue", "continue"));
  command.options.forEach((label, i) => line.append(act(label, `option:${i}`)));
  if (command.status === "too-few-answers") {
    const change = command.role ? button("Change models", () => edit(command.role!)) : act("Change models", "choose-again");
    line.append(act("Try again", "try-again"), change);
  }
  if (command.status === "round-limit" && !["issue", "review-issue", "implement", "review-pr"].includes(command.name)) line.append(act("Pass it", "pass"));
  line.append(ENDED.includes(command.status) ? act("Close", "close") : act("Stop", "stop"));
  box.replaceChildren(head, line);
}

/** A line of the list above the message box, and what picking it does. */
interface Suggestion {
  label: string;
  about: string;
  warning?: boolean;
  pick(): void;
}

// What is listed now, and the line Enter or Tab takes.
let suggestions: Suggestion[] = [];
let chosen = 0;
let listed = "";

/** Puts `text` in place of the message up to the cursor. */
function complete(upTo: number, text: string): void {
  message.setRangeText(text, 0, upTo, "end");
  message.focus();
  drawSuggestions();
}

/**
 * What fits what is being typed: commands after "/", roles after an "@" at the start of the
 * message, which is the only place one picks who the message is for.
 */
function suggest(): Suggestion[] {
  const before = message.value.slice(0, message.selectionStart);
  const command = /^\/([a-z0-9-]*)$/.exec(message.value)?.[1];
  if (command !== undefined) {
    return (teamView?.commands ?? [])
      .filter((c) => c.name.startsWith(command))
      .map((c) => ({ label: `/${c.name}`, about: c.refused ?? c.about, warning: !!c.refused, pick: () => complete(before.length, `/${c.name} `) }));
  }
  const mention = /^(\s*(?:@[a-z-]+[,:\s]+)*)@([a-z-]*)$/.exec(before);
  if (!mention) return [];
  const [, earlier, typed] = mention;
  const named = [...earlier.matchAll(/@([a-z-]+)/g)].map((found) => found[1]);
  return (teamView?.open?.roles ?? [])
    .filter((role) => role.name.startsWith(typed) && !named.includes(role.name))
    .map((role) => ({ label: `@${role.name}`, about: role.member ? "in chat" : "", pick: () => complete(before.length, `${earlier}@${role.name} `) }));
}

function drawSuggestions(): void {
  suggestions = suggest();
  const names = suggestions.map((s) => s.label).join();
  if (names !== listed) chosen = 0;
  listed = names;
  const list = byId("command-list");
  list.hidden = !suggestions.length;
  list.replaceChildren(
    ...suggestions.map((suggestion, i) => {
      const row = element("li", "");
      const pick = button(suggestion.label, suggestion.pick);
      pick.setAttribute("aria-current", String(i === chosen));
      row.append(pick, element("span", suggestion.warning ? "warning" : "small", suggestion.about));
      return row;
    }),
  );
  list.children[chosen]?.scrollIntoView({ block: "nearest" });
}

/** The keys of the list: up and down move, Tab takes, Escape closes. Says whether it used the key. */
function suggestionKey(event: KeyboardEvent): boolean {
  if (!suggestions.length || event.isComposing) return false;
  // Enter completes a role half typed; a command is sent as before.
  const role = suggestions[chosen].label.startsWith("@");
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    chosen = (chosen + (event.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length;
    drawSuggestions();
  } else if ((event.key === "Tab" && !event.shiftKey) || (event.key === "Enter" && !event.shiftKey && role)) suggestions[chosen].pick();
  else if (event.key === "Escape") {
    suggestions = [];
    byId("command-list").hidden = true;
  } else return false;
  event.preventDefault();
  return true;
}

/** The dot of a role: its session decides when it has one (yellow once compacted). */
function dotOf(role: RoleView): { cls: string; title: string } {
  const state = role.session?.state;
  if (state === "compacted") return { cls: "compacted", title: "compacted, idle" };
  if (state === "compacting") return { cls: "working", title: "compacting" };
  if (state === "failed") return { cls: "blocked", title: `needs fixing: ${role.session?.alert ?? ""}` };
  return { cls: role.state, title: role.state === "blocked" ? "needs fixing" : role.state };
}

/** m:ss from a deadline, worked out from the clock each time. */
function countdown(deadlineAt: number): string {
  const left = Math.max(0, Math.ceil((deadlineAt - Date.now()) / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

// The countdowns tick on their own; nothing is asked of the main process each second.
setInterval(() => {
  for (const el of document.querySelectorAll<HTMLElement>(".countdown[data-deadline]")) el.textContent = countdown(Number(el.dataset.deadline));
  for (const el of document.querySelectorAll<HTMLElement>(".elapsed[data-since]")) el.textContent = elapsed(Number(el.dataset.since));
}, 1000);

/** The roles as the list shows them: members of the chat first, the usual order within each group. */
const rolesInOrder = (view: TeamView): RoleView[] => [...(view.open?.roles ?? [])].sort((a, b) => Number(!!b.member) - Number(!!a.member));

/** The role list with its dots. */
function drawRoles(view: TeamView): void {
  // The tutorial points at the first role, the first count of tokens and the first gray role.
  let grayNamed = false;
  let tokensNamed = false;
  byId("roles").replaceChildren(
    ...rolesInOrder(view).map((role, n) => {
      const row = element("li", "");
      const open = button("", () => {
        if (narrow.matches) showRoles(false);
        if (view.open?.command?.replyRole) return message.focus();
        void request(() => team.act("talk", role.name));
        // On a phone that would open the keyboard over the chat.
        if (!narrow.matches) message.focus();
      });
      const { cls, title } = dotOf(role);
      const dot = element("span", `dot ${cls}`);
      dot.title = title;
      open.append(dot, element("span", "", role.name));
      if (role.member) open.append(element("span", "badge", "in chat"));
      if (role.using) open.append(element("span", "badge", `fallback ${role.using}`));
      if (role.models[role.using].api) open.append(element("span", "badge", "[api]"));
      const { session } = role;
      if (session?.deadlineAt !== undefined) {
        const left = element("span", "countdown", countdown(session.deadlineAt));
        left.dataset.deadline = String(session.deadlineAt);
        left.title = "time until this session is compacted for being idle";
        open.append(left);
      } else if (session?.percent !== undefined) open.append(element("span", "countdown", `${session.percent}%`));
      open.setAttribute("aria-current", String((view.open?.command?.replyRole ?? view.open?.direct ?? editing) === role.name));
      row.append(open);
      const compact = button("Compact", () => void request(() => team.act("compact", role.name)));
      compact.title = `${role.name} rewrites its context files and starts a new session from them`;
      compact.disabled = !session || session.state === "working" || session.state === "compacting" || !!session.forked;
      const agents = button("Agents", () => (editing === role.name ? edit("") : edit(role.name)));
      agents.setAttribute("aria-expanded", String(editing === role.name));
      row.append(compact, agents);
      if (role.tokens) {
        const used = element("div", "role-tokens", "this feature ");
        used.append(tokenText(role.tokens));
        row.append(used);
        if (!tokensNamed) tutorialTarget(used, "role-tokens");
        tokensNamed = true;
      }
      if (n === 0) {
        tutorialTarget(open, "role-row");
        tutorialTarget(agents, "agents");
      }
      if (cls === "blocked" && !grayNamed) {
        tutorialTarget(row, "role-gray");
        grayNamed = true;
      }
      return row;
    }),
  );
}

/** Saves a role's list with one entry moved. */
function move(role: RoleView, from: number, to: number): void {
  if (onWeb || to < 0 || to >= role.models.length || from === to || from < 0) return;
  const models = role.models.map(keep);
  models.splice(to, 0, ...models.splice(from, 1));
  void request(() => team.setModels(role.name, models)).then(() => {
    document.querySelector<HTMLElement>(`#models li:nth-child(${to + 1})`)?.focus();
  });
}

/** The model list of the role being edited: drag, or focus a row and press the up and down keys. */
function drawEditor(view: TeamView): void {
  const role = view.open?.roles.find((r) => r.name === editing);
  byId("editor").hidden = !role;
  if (!role) return;
  byId("editor-role").textContent = `${role.name}: primary agent, then its fallbacks`;
  const state = role.session?.state;
  byId<HTMLButtonElement>("refresh-skill").disabled = state === "working" || state === "compacting";
  drawSession(role);
  byId("docs-folder").textContent = role.docs ? `Documents: ${role.docs}/` : "Documents: no folder yet";
  const warning = byId("editor-warning");
  warning.hidden = true;
  const focused = [...document.querySelectorAll("#models li")].indexOf(document.activeElement as Element);
  byId("models").replaceChildren(
    ...role.models.map((model, n) => {
      const row = element("li", "");
      row.tabIndex = 0;
      row.draggable = !onWeb;
      row.append(element("div", "", `${place(n)}: ${model.cli} · ${model.model}${model.account ? ` · ${model.accountName}` : ""}`));
      const facts = [model.effort || "default effort"];
      if (n === role.using) facts.push("in use");
      if (model.api) facts.push("[api]");
      if (model.problem) facts.push(`not available (${model.problem})`);
      if (model.until) facts.push(`not available until ${new Date(model.until).toLocaleTimeString()} (${model.why})`);
      row.append(element("div", "small", facts.join(" · ")));
      const actions = element("div", "row");
      if (n && !onWeb) actions.append(button("Make primary", () => move(role, n, 0)));
      const remove = button("Remove", () => {
        const rest = role.models.filter((_, i) => i !== n).map(keep);
        void request(() => team.setModels(role.name, rest));
      });
      remove.disabled = role.models.length === 1;
      if (!onWeb) actions.append(remove);
      if (model.until) actions.append(button("Try again", () => void request(() => team.act("try-again", role.name))));
      row.append(actions);
      row.addEventListener("keydown", (event) => {
        if (event.target !== row || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
        event.preventDefault();
        move(role, n, n + (event.key === "ArrowUp" ? -1 : 1));
      });
      row.addEventListener("dragstart", () => (dragged = n));
      row.addEventListener("dragover", (event) => event.preventDefault());
      row.addEventListener("drop", (event) => {
        event.preventDefault();
        move(role, dragged, n);
        dragged = -1;
      });
      return row;
    }),
  );
  if (focused >= 0) document.querySelector<HTMLElement>(`#models li:nth-child(${focused + 1})`)?.focus();
}

/** The role's session: how full it is, what needs attention, and the New button. */
function drawSession(role: RoleView): void {
  const { session } = role;
  const facts = [session ? session.state : "no session yet"];
  if (session?.percent !== undefined) facts.push(`${session.percent}% of its window`);
  const box = byId("session-box");
  box.replaceChildren(element("div", "small", facts.join(" · ")));
  if (session?.alert) box.append(element("div", "warning", session.alert));
  const row = element("div", "row");
  row.append(
    button("New", () => {
      const lost = role.loses ? `\n\n${role.loses}` : "";
      if (confirm(`Start ${role.name} with a new session? Everything it remembers is lost; its next call starts from its role file and the project files.${lost}`)) {
        void request(() => team.act("new", role.name));
      }
    }),
  );
  box.append(row);
}

/** The topics between roles; one that waits for you says how to decide. */
function drawTopics(view: TeamView): void {
  byId("topics").replaceChildren(
    ...(view.open?.topics ?? []).slice(-8).map((t) => {
      const wait = t.status === "needs-user" ? ` · /decide ${t.id} your decision` : "";
      return element("li", "", `#${t.id} ${t.from} → ${t.to}: ${t.status} (${t.exchanges})${wait}`);
    }),
  );
}

/** Opens a role's model list, or with "" closes it. */
function edit(role: string): void {
  editing = role;
  // The models form is in the Roles panel.
  if (role) showRoles();
  byId("docs-error").textContent = "";
  if (teamView) {
    drawRoles(teamView);
    drawEditor(teamView);
  }
}

/** Reads the team again and draws it. */
async function drawTeam(): Promise<void> {
  await request(async () => {
    teamView = await team.view();
    const problem = byId("skills-error");
    problem.title = teamView.skillsError;
    problem.hidden = !teamView.skillsError;
    byId("settings-skills-error").textContent = teamView.skillsError;
    headerAccounts = teamView.accounts;
    drawHeader();
    drawAccountChoices("model", teamView.accounts);
    drawProjects(teamView);
    followThread(teamView);
    drawChannelHead(teamView);
    drawChat(teamView);
    drawThread(teamView);
    drawSteps(teamView);
    drawBar(teamView);
    drawSuggestions();
    drawRoles(teamView);
    drawTopics(teamView);
    drawEditor(teamView);
    byId<HTMLButtonElement>("composer").querySelector("button")!.disabled = !teamView.open;
    tutorialHooks.redraw();
  });
}

// Many changes can arrive together; draw once for them.
let drawing: ReturnType<typeof setTimeout> | undefined;
team.onChanged(() => {
  drawing ??= setTimeout(() => {
    drawing = undefined;
    void drawTeam();
  }, 50);
});

byId("compact-all").addEventListener("click", () => void request(() => team.act("compact-all")));
byId("docs-browse").addEventListener("click", () => {
  const role = editing;
  void request(async () => {
    byId("docs-error").textContent = await team.browseDocs(role);
  });
});
byId("tab-team").addEventListener("click", () => showView("team"));
byId("tab-tutorial").addEventListener("click", () => showView(byId("page-tutorial").hidden ? "tutorial" : "team"));
byId("tutorial-back").addEventListener("click", () => showView("team"));
byId("tab-commands").addEventListener("click", () => showView("commands"));
byId("tab-clis").addEventListener("click", () => showView("clis"));
byId("new-project").addEventListener("click", () => (projectForm.hidden = !projectForm.hidden));
byId("project-folder").addEventListener("click", () =>
  void request(async () => (projectPath.textContent = await team.pickProjectFolder())),
);
projectForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const name = byId<HTMLInputElement>("project-name").value;
  const brief = byId<HTMLTextAreaElement>("project-brief").value;
  void request(async () => {
    await team.createProject(name, brief);
    projectForm.reset();
    projectForm.hidden = true;
    projectPath.textContent = "";
  });
});

/** The chat on the screen: what you write goes there, whatever changed since it was drawn. */
function chatPlace(): ChatPlace | undefined {
  const open = teamView?.open;
  return open && { project: open.project, session: open.session, direct: open.direct };
}

/** Sends the message box; it is kept when sending fails. */
function sendMessage(): void {
  const text = message.value;
  // A tour only points: what is typed in its "Try it" steps is never sent.
  if (tutorialHooks.running()) return;
  const at = chatPlace();
  if (!at || !text.trim()) return;
  void request(async () => {
    await team.send(text, undefined, at);
    message.value = "";
    drawSuggestions();
    chatBox.scrollTop = chatBox.scrollHeight;
  });
}

/** Sends the thread's box; it is kept when sending fails. */
function sendReply(): void {
  const text = threadBox.value;
  const root = openedThread;
  const at = chatPlace();
  if (tutorialHooks.running() || root === undefined || !text.trim()) return;
  void request(async () => {
    await team.send(text, root, at);
    threadBox.value = "";
    threadList.scrollTop = threadList.scrollHeight;
  });
}
byId("thread-form").addEventListener("submit", (event) => {
  event.preventDefault();
  sendReply();
});
threadBox.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || touch.matches || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  sendReply();
});

byId("composer").addEventListener("submit", (event) => {
  event.preventDefault();
  sendMessage();
});
message.addEventListener("input", drawSuggestions);
message.addEventListener("click", drawSuggestions);
message.addEventListener("keydown", (event) => {
  if (suggestionKey(event)) return;
  // While a Thai or other input method is composing, Enter belongs to it.
  // A phone's Enter starts a new line; there the button sends.
  if (event.key !== "Enter" || touch.matches || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  sendMessage();
});

// The Team view and Settings each have a form that adds a model; `form` is its prefix of ids.
type ModelForm = "model" | "defaults";

/** The place the form's models come from. */
const sourceOf = (form: ModelForm) => SOURCES[byId<HTMLSelectElement>(`${form}-cli`).value] ?? SOURCES.claude;

/** The accounts that can run what the form holds now, after "your sign-in". */
function drawAccountChoices(form: ModelForm, accounts: AccountView[]): void {
  const { cli, prefix } = sourceOf(form);
  const provider = prefix.slice(0, -1);
  const select = byId<HTMLSelectElement>(`${form}-account`);
  const chosen = select.value;
  const fitting = accounts.filter((a) => a.cli === cli && (cli !== "opencode" || a.provider === provider));
  select.replaceChildren(new Option("your sign-in", ""), ...fitting.map((a) => new Option(a.name, a.id)));
  select.value = fitting.some((a) => a.id === chosen) ? chosen : "";
}

/** An agy name and the effort at its end, as `agy models` lists them; validChoice in the main process splits it the same way. */
function agyName(name: string): { model: string; effort?: string } {
  const [, model, effort] = /^(.+)-(low|medium|high|xhigh|max)$/.exec(name) ?? [];
  return model ? { model, effort } : { model: name };
}

/** Suggests the model names of the chosen place; for agy also the ones your plan lists. */
function suggestModels(form: ModelForm): void {
  const source = sourceOf(form);
  const suggest = (names: string[]) =>
    byId(`${form}-names`).replaceChildren(...[...new Set(names)].map((name) => Object.assign(document.createElement("option"), { value: name })));
  suggest(source.names);
  // No agy model has the effort "max".
  const effort = byId<HTMLSelectElement>(`${form}-effort`);
  effort.querySelector<HTMLOptionElement>("option:last-child")!.disabled = source.cli === "agy";
  if (source.cli !== "agy") return;
  if (effort.value === "max") effort.value = "xhigh";
  void team.agyModels().then((listed) => {
    if (sourceOf(form) === source) suggest([...source.names, ...listed.map((name) => agyName(name).model)]);
  }, () => {});
}

/** The model the form holds, or nothing after saying what is wrong with it. */
function typedModel(form: ModelForm): ModelChoice | undefined {
  const { cli, prefix } = sourceOf(form);
  const typed = byId<HTMLInputElement>(`${form}-name`).value.trim();
  const added = keep({
    cli,
    // A name typed without its provider gets it; one with another provider is refused below.
    model: prefix && !typed.includes("/") ? prefix + typed : typed,
    effort: byId<HTMLSelectElement>(`${form}-effort`).value,
    account: byId<HTMLSelectElement>(`${form}-account`).value,
    ...(cli === "agy" ? agyName(typed) : {}),
  });
  if (!/^[A-Za-z0-9][A-Za-z0-9._/:-]{0,99}$/.test(added.model)) return void alert("A model name has letters, digits and . _ / : - only.");
  if (prefix && !added.model.startsWith(prefix)) return void alert(`A model from here starts with ${prefix}`);
  return added;
}

/** Keeps a form's suggestions and accounts matching its AI and model. */
function wireModelForm(form: ModelForm): void {
  // The header gets a new account a moment after Settings does.
  const accounts = () => drawAccountChoices(form, (form === "defaults" ? settingsView?.accounts : undefined) ?? headerAccounts);
  byId(`${form}-cli`).addEventListener("change", () => {
    byId<HTMLInputElement>(`${form}-name`).value = "";
    accounts();
    suggestModels(form);
  });
  accounts();
  suggestModels(form);
}

byId("model-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const role = teamView?.open?.roles.find((r) => r.name === editing);
  const added = role && typedModel("model");
  if (!role || !added) return;
  if (role.models.length >= MAX_AGENTS) return alert(`${role.name} already has a primary agent and ${MAX_AGENTS - 1} fallbacks. Remove one first.`);
  if (role.models.some((m) => m.cli === added.cli && m.model === added.model && (m.account ?? "") === (added.account ?? ""))) return alert("That agent is already in the list.");
  if (!sourceOf("model").names.includes(added.model) && !teamView?.open?.roles.some(r => r.models.some(m => m.cli === added.cli && m.model === added.model)) &&
      !confirm("New model. Confirm this provider is cleared to receive project content before adding it.")) return;
  void request(async () => {
    await team.setModels(role.name, [...role.models.map(keep), added]);
    byId<HTMLInputElement>("model-name").value = "";
    // The next model is on your own sign-in unless you choose to pay again.
    byId<HTMLSelectElement>("model-account").value = "";
  });
});

byId("refresh-skill").addEventListener("click", () => {
  const role = teamView?.open?.roles.find((r) => r.name === editing);
  if (!role) return;
  const lost = role.loses ? `\n\n${role.loses}` : "";
  const text = `Refresh ${role.name}? Its session is cleared and a new one loads its skill, its context files and this conversation. What it has not written to its context files is lost.${lost}`;
  if (confirm(text)) void request(() => team.act("refresh-skill", role.name));
});

wireModelForm("model");
void drawTeam();

// The roles cannot run without their skills: the warning opens Settings at the skills folder.
byId("skills-error").addEventListener("click", () => {
  showView("settings");
  showSettings("roles");
});
byId("tab-general").addEventListener("click", () => showView("settings"));

/** Shows or hides the projects panel and remembers it. */
function setProjects(shown: boolean): void {
  byId("view-team").classList.toggle("no-projects", !shown);
  // A hidden panel takes no focus and is not read out.
  byId("panel-projects").inert = !shown;
  // The button that brings it back is there only while the panel is away.
  byId("show-projects").hidden = shown;
  byId("menu-projects").setAttribute("aria-expanded", String(shown));
  if (narrow.matches) {
    if (shown) setRight(undefined);
    return coverChat();
  }
  localStorage.setItem("panel-projects", shown ? "shown" : "hidden");
}
byId("toggle-projects").addEventListener("click", () => setProjects(false));
byId("show-projects").addEventListener("click", () => setProjects(true));
byId("menu-projects").addEventListener("click", () => setProjects(byId("menu-projects").getAttribute("aria-expanded") !== "true"));

/** Whether a panel lies over the chat, on a narrow page: then only the panel can be used, and a press beside it closes it. */
function coverChat(): void {
  const { classList } = byId("view-team");
  byId("center").inert = narrow.matches && !(classList.contains("no-projects") && classList.contains("no-right"));
}
byId("view-team").addEventListener("click", (event) => {
  if (!narrow.matches || event.target !== byId("view-team")) return;
  setProjects(false);
  setRight(undefined);
});

/** The right side shows one panel at a time, or none. A closing panel stays drawn while it slides out. */
function setRight(panel: "roles" | "thread" | undefined): void {
  const view = byId("view-team");
  view.classList.toggle("no-right", !panel);
  // The button that brings it back is there only while the panel is away.
  byId("show-right").hidden = !!panel;
  if (panel) view.classList.toggle("thread-open", panel === "thread");
  for (const name of ["roles", "thread"] as const) {
    if (panel) byId(`panel-${name}`).hidden = name !== panel;
    byId(`panel-${name}`).inert = name !== panel;
    byId(`menu-${name}`).setAttribute("aria-expanded", String(name === panel));
  }
  if (narrow.matches && panel) setProjects(false);
  coverChat();
  // It says when a question waits in a thread that is not shown.
  if (teamView) drawBar(teamView);
}

/** Opens the Roles panel, or closes it, and remembers which. */
function showRoles(shown = true): void {
  if (!narrow.matches) localStorage.setItem("panel-roles", shown ? "shown" : "hidden");
  setRight(shown ? "roles" : undefined);
}
/** The panels as you left them; on a narrow page all are away. */
function placePanels(): void {
  setProjects(!narrow.matches && localStorage.getItem("panel-projects") !== "hidden");
  setRight(narrow.matches || localStorage.getItem("panel-roles") === "hidden" ? undefined : "roles");
}
placePanels();
narrow.addEventListener("change", placePanels);
byId("toggle-roles").addEventListener("click", () => showRoles(false));
byId("menu-roles").addEventListener("click", () => showRoles(byId("menu-roles").getAttribute("aria-expanded") !== "true"));
byId("toggle-thread").addEventListener("click", () => setRight(undefined));
// The panel that was closed comes back.
byId("show-right").addEventListener("click", () => (byId("view-team").classList.contains("thread-open") ? setRight("thread") : showRoles()));
byId("menu-thread").addEventListener("click", () => setRight(byId("menu-thread").getAttribute("aria-expanded") === "true" ? undefined : "thread"));
clearThread();

// Files dropped on the chat: their paths go into the message, one per line. The roles run with
// full access to this Mac, so a path is all they need to read the file; nothing is copied.
const dropZone = byId("page-chat");
const hasFiles = (event: DragEvent): boolean => [...(event.dataTransfer?.types ?? [])].includes("Files");
dropZone.addEventListener("dragover", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  event.dataTransfer!.dropEffect = "copy";
  dropZone.classList.add("dropping");
});
dropZone.addEventListener("dragleave", (event) => {
  if (!dropZone.contains(event.relatedTarget as Node | null)) dropZone.classList.remove("dropping");
});
dropZone.addEventListener("drop", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dropZone.classList.remove("dropping");
  const paths = [...(event.dataTransfer?.files ?? [])].map((file) => team.pathForFile(file)).filter(Boolean);
  if (!paths.length) return;
  const { selectionStart: start, selectionEnd: end, value } = message;
  const before = value.slice(0, start);
  const text = `${before && !before.endsWith("\n") ? "\n" : ""}${paths.join("\n")}\n`;
  message.setRangeText(text, start, end, "end");
  message.dispatchEvent(new Event("input", { bubbles: true }));
  message.focus();
});
// A file dropped anywhere else must not replace the window with that file.
for (const type of ["dragover", "drop"]) {
  window.addEventListener(type, (event) => {
    if (!dropZone.contains(event.target as Node)) event.preventDefault();
  });
}
