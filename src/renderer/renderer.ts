// Window script. Loaded as a plain script after xterm, so it has no imports.
// Everything from the main process is shown as text, never as HTML.
declare const desktop: DesktopApi;
declare const Terminal: typeof import("@xterm/xterm").Terminal;
declare const FitAddon: { FitAddon: typeof import("@xterm/addon-fit").FitAddon };

const LABELS: Record<CliState, string> = {
  "logged-in": "Signed in",
  "logged-out": "Not signed in",
  "not-installed": "not installed",
  unknown: "unknown",
};

// The window has no unit tests; every function here is checked by `pnpm smoke` or by hand.

/** The element with this id. */
function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

/** In a browser, not the app's window: what only the window can do is not shown. The server refuses it too. */
const onWeb = document.documentElement.classList.contains("web");
/** A phone or a narrow browser: one column, and one panel at a time slides over it. The app's window is never this narrow; style.css has the same width. */
const narrow = matchMedia("(max-width: 860px)");
/** Fingers only: nothing to hover with, and no Shift+Enter. */
const touch = matchMedia("(hover: none)");

const list = byId<HTMLUListElement>("clis");
const refresh = byId<HTMLButtonElement>("refresh");
const stopButton = byId<HTMLButtonElement>("stop");
const title = byId("title");
const empty = byId("empty");
const folder = byId("folder");

const terminal = new Terminal({
  fontFamily: "ui-monospace, Menlo, monospace",
  fontSize: 15,
  theme: { background: "#14161a" },
});
const fit = new FitAddon.FitAddon();
terminal.loadAddon(fit);
terminal.open(byId("terminal"));

let session = 0;
let statuses: CliStatus[] = [];
// Output, or even the exit, can arrive before start() has returned the session number.
let starting = false;
let early: [number, string][] = [];
let earlyExits: [number, number][] = [];

/** A new element holding plain text. */
function element(tag: string, className: string, text = ""): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

/** A new button that runs `run` when pressed. */
function button(label: string, run: () => void): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.textContent = label;
  node.addEventListener("click", run);
  return node;
}

/** Marks the terminal as ended and checks the logins again. */
function ended(code: number): void {
  session = 0;
  stopButton.hidden = true;
  terminal.writeln(`\r\n[ended with code ${code}]`);
  // A sign-in may just have finished.
  void check();
}

/** Opens a CLI in the terminal pane, after asking when one is already running. */
async function open(cli: CliStatus, action: TerminalAction): Promise<void> {
  if (starting) return;
  if (session && !confirm("Stop the running terminal and open another?")) return;
  if (session) desktop.stop(session);
  session = 0;
  stopButton.hidden = true;
  terminal.reset();
  fit.fit();
  empty.hidden = true;
  title.textContent = `${cli.name}: ${action === "signin" ? "sign in" : "terminal"}`;
  starting = true;
  early = [];
  earlyExits = [];
  try {
    session = await desktop.start(cli.id, action, terminal.cols, terminal.rows);
    for (const [n, data] of early) if (n === session) terminal.write(data);
    stopButton.hidden = false;
    terminal.focus();
    const exit = earlyExits.find(([n]) => n === session);
    if (exit) ended(exit[1]);
  } catch (error) {
    terminal.writeln(`Could not start: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    starting = false;
    early = [];
    earlyExits = [];
  }
}

/** The usage lines of one row: a bar per window, then the note. */
function usageBlock(usage: CliUsage): HTMLElement {
  const block = element("div", "usage");
  for (const w of usage.windows) {
    const line = element("div", "window");
    const bar = document.createElement("meter");
    bar.min = 0;
    bar.max = 100;
    bar.low = 15;
    bar.high = 40;
    bar.optimum = 100;
    bar.value = w.leftPercent;
    line.append(element("span", "", w.label), bar, element("span", "", `${w.leftPercent}% left`));
    const resets = w.resetsAt ? new Date(w.resetsAt * 1000).toLocaleString() : w.resets;
    if (resets) line.title = `Resets ${resets}`;
    block.append(line);
  }
  if (usage.note) block.append(element("div", "note", usage.note));
  return block;
}

/**
 * The field for your OpenCode usage key. Saving sends it to the main process, which keeps it, and
 * checks the CLIs again. Checked by hand.
 */
function keyForm(): HTMLElement {
  const form = document.createElement("form");
  form.className = "key";
  const input = document.createElement("input");
  input.type = "password";
  input.placeholder = "OpenCode Go API key";
  input.setAttribute("aria-label", "OpenCode Go API key");
  input.autocomplete = "off";
  const save = document.createElement("button");
  save.textContent = "Save";
  const why = element("div", "note");
  why.setAttribute("role", "alert");
  form.append(input, save, button("Cancel", () => render()), why);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!input.value.trim()) return;
    why.textContent = await desktop.usageKey(input.value);
    if (why.textContent) return;
    input.value = "";
    form.remove();
    await check();
  });
  return form;
}

/** Removes the saved key after asking, then checks the CLIs again. Checked by hand. */
async function forgetKey(): Promise<void> {
  if (!confirm("Forget the saved OpenCode usage key?")) return;
  await desktop.usageKey("");
  await check();
}

const AI_LABELS: Record<CliId, string> = { claude: "Claude", codex: "Codex", opencode: "OpenCode", agy: "agy" };

/** Set by the Team view, so the header can name each AI's API accounts. */
let headerAccounts: AccountView[] = [];

/**
 * The two lines of an AI: what is left of its 5 hour and weekly windows, the lower one when there
 * are several. agy's plan may have no 5 hour window, so that line shows only when it reports one.
 */
function usageLines(cli: CliStatus): HTMLElement[] {
  return ["5h", "weekly"].flatMap((label) => {
    const left = cli.usage.windows.filter((w) => w.label === label).map((w) => w.leftPercent);
    if (!left.length && cli.id === "agy" && label === "5h") return [];
    const line = element("span", "usage-line");
    line.append(element("span", "", `${label} `), element("span", "", left.length ? `${Math.min(...left)}%` : "?"));
    return [line];
  });
}

/** The header: what is left of each AI, with the detail on hover and keyboard focus. A press reads it again. */
function drawHeader(): void {
  const box = byId("usage");
  const focused = document.activeElement?.closest<HTMLElement>("#usage [data-ai]")?.dataset.ai;
  box.replaceChildren(
    ...statuses.map((cli) => {
      const left = cli.left === undefined ? "?" : `${cli.left}%`;
      const item = element("div", "usage-item");
      const reread = button("", () => void check());
      reread.append(element("span", "usage-name", AI_LABELS[cli.id]), ...usageLines(cli));
      reread.dataset.ai = cli.id;
      reread.setAttribute("aria-describedby", `usage-${cli.id}`);
      const panel = element("div", "usage-panel");
      panel.id = `usage-${cli.id}`;
      panel.setAttribute("role", "tooltip");
      panel.append(element("div", "", cli.left === undefined ? `${AI_LABELS[cli.id]}: unknown` : `${AI_LABELS[cli.id]}: ${left} left`));
      for (const w of cli.usage.windows) {
        const resets = w.resetsAt ? new Date(w.resetsAt * 1000).toLocaleString() : w.resets;
        panel.append(element("div", "small", `${w.label}: ${w.leftPercent}% left${resets ? `, resets ${resets}` : ""}`));
      }
      if (cli.usage.note) panel.append(element("div", "small", cli.usage.note));
      const accounts = headerAccounts.filter((a) => a.cli === cli.id).map((a) => a.name);
      if (accounts.length) panel.append(element("div", "small", `API accounts: ${accounts.join(", ")}`));
      item.append(reread, panel);
      return item;
    }),
  );
  if (focused) box.querySelector<HTMLElement>(`[data-ai="${focused}"]`)?.focus();
}

/** Redraws the four CLI rows. */
function render(): void {
  list.replaceChildren(
    ...statuses.map((cli) => {
      const row = element("li", cli.state);
      row.dataset.id = cli.id;
      const name = element("div", "name");
      name.append(element("span", "dot"), element("span", "", cli.name), element("span", "state", LABELS[cli.state]));
      const actions = element("div", "actions");
      if (cli.state === "not-installed") {
        actions.append(button("Get it", () => void desktop.openSite(cli.id)));
      } else {
        actions.append(button("Open", () => void open(cli, "run")));
        // A signed-in CLI shows that in green at the top of its row instead.
        if (cli.state !== "logged-in") actions.append(button("Sign in", () => void open(cli, "signin")));
      }
      if (cli.usage.key === false) {
        const add = button("Add usage key", () => {
          const form = keyForm();
          actions.after(form);
          add.disabled = true;
          form.querySelector("input")!.focus();
        });
        actions.append(add);
      }
      if (cli.usage.key) actions.append(button("Forget key", () => void forgetKey()));
      row.append(name, element("div", "detail", cli.detail), usageBlock(cli.usage), actions);
      return row;
    }),
  );
}

let checking = false;
let checkAgain = false;

/** Asks the main process for the login states and usage and shows them, one reading at a time. */
async function check(): Promise<void> {
  if (checking) {
    checkAgain = true;
    return;
  }
  checking = true;
  refresh.disabled = true;
  refresh.textContent = "Checking…";
  try {
    statuses = await desktop.status();
    drawHeader();
    // A key you are typing must not be wiped by a reading that you did not ask for.
    if (!list.querySelector("form.key")) render();
  } catch {
    list.replaceChildren(element("li", "", "Could not check the CLIs. Press Check again."));
  } finally {
    refresh.disabled = false;
    refresh.textContent = "Check again";
    checking = false;
    if (checkAgain) {
      checkAgain = false;
      void check();
    }
  }
}

desktop.onData((n, data) => {
  if (starting) early.push([n, data]);
  else if (n === session) terminal.write(data);
});
desktop.onExit((n, code) => {
  if (starting) earlyExits.push([n, code]);
  else if (n === session) ended(code);
});
terminal.onData((data) => {
  if (session) desktop.input(session, data);
});
new ResizeObserver(() => {
  fit.fit();
  if (session) desktop.resize(session, terminal.cols, terminal.rows);
}).observe(byId("terminal"));

stopButton.addEventListener("click", () => {
  if (session) desktop.stop(session);
});
refresh.addEventListener("click", () => void check());
byId("choose").addEventListener("click", async () => {
  folder.textContent = await desktop.chooseFolder();
});
void desktop.folder().then((path) => (folder.textContent = path));
void check();

/**
 * Lets a side menu be dragged wider or narrower by its right edge, or with the arrow keys, and
 * remembers the width. `name` is the CSS variable its column reads; menus that share it move together.
 */
function resizable(panel: HTMLElement, name: string): void {
  const handle = element("div", "resizer");
  handle.setAttribute("role", "separator");
  handle.setAttribute("aria-orientation", "vertical");
  handle.setAttribute("aria-label", "Menu width");
  handle.tabIndex = 0;
  const root = document.documentElement;
  const set = (width: number) => {
    const kept = Math.round(Math.min(480, Math.max(150, width)));
    root.style.setProperty(name, `${kept}px`);
    localStorage.setItem(name, String(kept));
  };
  const saved = Number(localStorage.getItem(name));
  if (saved) set(saved);
  handle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    handle.classList.add("dragging");
    document.getElementById("view-team")?.classList.add("resizing");
  });
  handle.addEventListener("pointermove", (event) => {
    if (handle.hasPointerCapture(event.pointerId)) set(event.clientX - panel.getBoundingClientRect().left);
  });
  handle.addEventListener("lostpointercapture", () => {
    handle.classList.remove("dragging");
    document.getElementById("view-team")?.classList.remove("resizing");
  });
  handle.addEventListener("keydown", (event) => {
    const step = event.key === "ArrowLeft" ? -10 : event.key === "ArrowRight" ? 10 : 0;
    if (!step) return;
    event.preventDefault();
    set(panel.getBoundingClientRect().width + step);
  });
  panel.append(handle);
}

resizable(document.getElementById("panel-projects")!, "--projects");
for (const panel of document.querySelectorAll<HTMLElement>("#view-settings > aside, #view-commands > aside")) resizable(panel, "--menu");
