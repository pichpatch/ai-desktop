// Window script. Loaded as a plain script after xterm, so it has no imports.
// Everything from the main process is shown as text, never as HTML.
declare const desktop: DesktopApi;
declare const Terminal: typeof import("@xterm/xterm").Terminal;
declare const FitAddon: { FitAddon: typeof import("@xterm/addon-fit").FitAddon };

const LABELS: Record<CliState, string> = {
  "logged-in": "logged in",
  "logged-out": "not logged in",
  "not-installed": "not installed",
  unknown: "unknown",
};

// The window has no unit tests; every function here is checked by `pnpm smoke` or by hand.

/** The element with this id. */
function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const list = byId<HTMLUListElement>("clis");
const refresh = byId<HTMLButtonElement>("refresh");
const stopButton = byId<HTMLButtonElement>("stop");
const title = byId("title");
const empty = byId("empty");
const folder = byId("folder");

const terminal = new Terminal({
  fontFamily: "ui-monospace, Menlo, monospace",
  fontSize: 13,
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
        actions.append(
          button("Open", () => void open(cli, "run")),
          button("Sign in", () => void open(cli, "signin")),
        );
      }
      row.append(name, element("div", "detail", cli.detail), actions);
      return row;
    }),
  );
}

/** Asks the main process for the login states and shows them, or says that it failed. */
async function check(): Promise<void> {
  refresh.disabled = true;
  refresh.textContent = "Checking…";
  try {
    statuses = await desktop.status();
    render();
  } catch {
    list.replaceChildren(element("li", "", "Could not check the CLIs. Press Check again."));
  } finally {
    refresh.disabled = false;
    refresh.textContent = "Check again";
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
