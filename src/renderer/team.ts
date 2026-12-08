// Projects, chat and roles. A plain script loaded after renderer.js, whose helpers it uses.
// Everything from the main process is shown as text, never as HTML.
// The window has no unit tests; every function here is checked by `pnpm smoke` or by hand.

const MODEL_NAMES: Record<AgentCliId, string[]> = {
  claude: ["claude-fable-5-2", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
  codex: ["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6-luna"],
  opencode: ["opencode-go/deepseek-v4.1-flash", "opencode/deepseek-v4.1-flash-free"],
};

let teamState: TeamState = { projects: [], skillsFolder: "", skillsProblem: "" };
let openProject = "";
let openSession = "";
let view: SessionView | undefined;
let chosenRole = "";
let directory = "";
let drawing = false;
let again = false;

/** Shows one of the middle views, and the roles beside the chat only. */
function show(id: "chat-view" | "project-view" | "accounts-view"): void {
  for (const other of ["chat-view", "project-view", "accounts-view"]) byId(other).hidden = other !== id;
  byId("roles-view").hidden = id !== "chat-view";
}

/** The words of a failed request, without Electron's wrapping. */
function reason(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

/** Shows or clears a warning line. */
function warn(id: string, text: string): void {
  byId(id).textContent = text;
  byId(id).hidden = !text;
}

/** Draws the list of projects and sessions. */
function drawProjects(): void {
  const rows = teamState.projects.map((project) => {
    const row = element("li", "");
    row.style.padding = "0";
    const name = element("div", "project-name", project.name);
    name.title = project.directory;
    row.append(name);
    for (const session of project.sessions) {
      const open = button(session.name, () => void select(project.id, session.id));
      if (project.id === openProject && session.id === openSession) open.className = "chosen";
      row.append(open);
    }
    row.append(
      button("+ New session", async () => {
        const session = await desktop.team.createSession(project.id);
        await load();
        await select(project.id, session);
      }),
    );
    return row;
  });
  byId("projects").replaceChildren(...rows);
  warn("skills-problem", teamState.skillsProblem);
  byId("skills").title = teamState.skillsFolder;
}

/** Reads the projects again. */
async function load(): Promise<void> {
  teamState = await desktop.team.state();
  drawProjects();
}

/** Opens a session. */
async function select(project: string, session: string): Promise<void> {
  openProject = project;
  openSession = session;
  chosenRole = "";
  view = undefined;
  byId("messages").replaceChildren();
  warn("send-error", "");
  const name = teamState.projects.find((p) => p.id === project)?.name ?? project;
  byId("chat-title").textContent = `${name} · ${session}`;
  show("chat-view");
  drawProjects();
  await draw();
  byId("message").focus();
}

/** Reads the open session and draws it; changes that arrive meanwhile are drawn once after. */
async function draw(): Promise<void> {
  if (!openSession) return;
  if (drawing) {
    again = true;
    return;
  }
  drawing = true;
  try {
    do {
      again = false;
      const [project, session] = [openProject, openSession];
      const next = await desktop.team.session(project, session);
      if (project !== openProject || session !== openSession) {
        again = true;
        continue;
      }
      const grew = next.messages.length !== view?.messages.length;
      view = next;
      if (grew) drawMessages();
      drawRun();
      drawRoles();
    } while (again);
  } finally {
    drawing = false;
  }
}

/** Draws the chat, each reply labelled with its role and model. */
function drawMessages(): void {
  const list = byId("messages");
  list.replaceChildren(
    ...view!.messages.map((m) => {
      if (m.from === "app") return element("li", "app", m.text);
      const row = element("li", "");
      const model = m.model ? ` · ${m.model}${m.api ? " [api]" : ""}` : "";
      const who = m.from === "owner" ? "You" : `${m.from}${m.to ? ` → ${m.to}` : ""}${model}`;
      row.append(element("div", "who", who), element("div", "text", m.text));
      return row;
    }),
  );
  list.scrollTop = list.scrollHeight;
}

/** Sends the owner's choice for a waiting run, showing why when it is refused. */
function act(run: () => Promise<void>): void {
  warn("send-error", "");
  void run()
    .catch((error) => warn("send-error", reason(error)))
    .finally(() => void draw());
}

/** Draws what the run is doing, with the buttons that fit. */
function drawRun(): void {
  const { status, role, model, activity } = view!.run;
  const bar = byId("run");
  bar.hidden = status === "idle";
  const [project, session] = [openProject, openSession];
  const answer = (label: string, value: RunAnswer) => button(label, () => act(() => desktop.team.answer(project, session, value)));
  const parts: Record<RunState, () => (HTMLElement | string)[]> = {
    idle: () => [],
    running: () => [
      element("span", "", [role, model, activity].filter(Boolean).join(" · ") || "Starting…"),
      button("Switch model", () => act(() => desktop.team.switchModel(project, session))),
      button("Stop", () => act(() => desktop.team.stop(project, session))),
    ],
    limit: () => [element("span", "", "The chain is at its limit."), answer("Continue", "continue"), answer("Stop", "stop")],
    "no-model": () => [
      element("span", "", `No model is available for ${role}.`),
      answer("Try again", "retry"),
      button("Change models", () => {
        chosenRole = role ?? "";
        drawRoles();
      }),
      answer("Stop", "stop"),
    ],
    interrupted: () => [element("span", "", `${role ?? "A role"} was interrupted.`), answer("Retry", "retry"), answer("Drop", "stop")],
  };
  bar.replaceChildren(...parts[status]());
  byId<HTMLButtonElement>("send").disabled = status === "running";
}

/** Saves the chosen role's models, showing why when they are refused. */
async function saveModels(models: ModelEntry[]): Promise<void> {
  warn("editor-error", "");
  try {
    const clean = models.map(({ cli, model, effort }) => ({ cli, model, effort }));
    await desktop.team.setModels(openProject, openSession, chosenRole, clean);
  } catch (error) {
    warn("editor-error", reason(error));
  }
  await draw();
}

/** Moves a model to another place in the list and keeps the focus on it. */
async function move(models: ModelEntry[], from: number, to: number): Promise<void> {
  if (to < 0 || to >= models.length || from === to) return;
  const next = [...models];
  next.splice(to, 0, ...next.splice(from, 1));
  await saveModels(next);
  (byId("models").children[to] as HTMLElement | undefined)?.focus();
}

/** Draws the roles with their dots, and the chosen role's model list. */
function drawRoles(): void {
  byId("roles").replaceChildren(
    ...view!.roles.map((role) => {
      const row = element("li", "");
      const first = role.models.find((m) => !m.awayUntil);
      const open = button("", () => {
        chosenRole = role.name;
        warn("editor-error", "");
        drawRoles();
      });
      const dot = element("span", `dot ${role.state}`);
      dot.title = role.state;
      open.append(dot, element("span", "", role.name), element("span", "used", first ? `${first.cli}${first.api ? " [api]" : ""}` : "none"));
      if (role.name === chosenRole) open.className = "chosen";
      row.append(open);
      return row;
    }),
  );
  const role = view!.roles.find((r) => r.name === chosenRole);
  byId("editor").hidden = !role;
  if (!role) return;
  byId("editor-title").textContent = `Models for ${role.name}`;
  const reviewer = role.name === "code-reviewer" || role.name === "issue-reviewer";
  warn("editor-warn", reviewer && role.models.length < 2 ? "A review needs at least 2 models." : "");
  // The list is not rebuilt unless it changed, so that a key press keeps its focus.
  const list = byId("models");
  const key = JSON.stringify([role.name, role.models]);
  if (list.dataset.key === key) return;
  list.dataset.key = key;
  list.replaceChildren(
    ...role.models.map((m, index) => {
      const row = document.createElement("li");
      row.tabIndex = 0;
      row.draggable = true;
      row.title = "Drag, or press the up and down keys, to change the order";
      const away = m.awayUntil ? ` · away until ${new Date(m.awayUntil).toLocaleTimeString()}` : "";
      const label = `${index + 1}. ${m.cli} · ${m.model}${m.effort ? ` · ${m.effort}` : ""}${m.api ? " [api]" : ""}`;
      row.append(
        element("span", "", `${label}${index === 0 ? " (used)" : ""}${away}`),
        button("Remove", () => void saveModels(role.models.filter((_, i) => i !== index))),
      );
      row.addEventListener("keydown", (event) => {
        const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
        if (!step) return;
        event.preventDefault();
        void move(role.models, index, index + step);
      });
      row.addEventListener("dragstart", (event) => event.dataTransfer?.setData("text/plain", String(index)));
      row.addEventListener("dragover", (event) => event.preventDefault());
      row.addEventListener("drop", (event) => {
        event.preventDefault();
        const from = Number.parseInt(event.dataTransfer?.getData("text/plain") ?? "", 10);
        if (Number.isInteger(from)) void move(role.models, from, index);
      });
      return row;
    }),
  );
}

/** Offers the model names that fit the chosen CLI. */
function drawNames(): void {
  const cli = byId<HTMLSelectElement>("add-cli").value as AgentCliId;
  byId("model-names").replaceChildren(...MODEL_NAMES[cli].map((name) => new Option(name)));
}

byId("add-cli").addEventListener("change", drawNames);
byId("add-model").addEventListener("submit", (event) => {
  event.preventDefault();
  const role = view?.roles.find((r) => r.name === chosenRole);
  if (!role) return;
  const cli = byId<HTMLSelectElement>("add-cli").value as AgentCliId;
  const model = byId<HTMLInputElement>("add-name").value.trim();
  const effort = byId<HTMLSelectElement>("add-effort").value;
  void saveModels([...role.models, { cli, model, effort }]).then(() => {
    if (byId("editor-error").hidden) byId<HTMLInputElement>("add-name").value = "";
  });
});

byId("composer").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = byId<HTMLTextAreaElement>("message");
  const text = input.value.trim();
  if (!text || view?.run.status === "running") return;
  const [project, session] = [openProject, openSession];
  input.value = "";
  act(() =>
    desktop.team.send(project, session, text).catch((error) => {
      // Give the words back, so a refused message is not lost.
      input.value ||= text;
      throw error;
    }),
  );
});
byId("message").addEventListener("keydown", (event) => {
  // Not while an input method is still composing a word.
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  byId<HTMLFormElement>("composer").requestSubmit();
});

byId("tab-accounts").addEventListener("click", () => show("accounts-view"));
byId("skills").addEventListener("click", async () => {
  teamState = await desktop.team.chooseSkills();
  drawProjects();
});
byId("new-project").addEventListener("click", () => {
  directory = "";
  byId<HTMLFormElement>("project-form").reset();
  byId("project-directory").textContent = "No folder chosen";
  warn("project-error", "");
  show("project-view");
  byId("project-name").focus();
});
byId("project-pick").addEventListener("click", async () => {
  directory = (await desktop.team.chooseDirectory()) || directory;
  byId("project-directory").textContent = directory || "No folder chosen";
});
byId("project-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const name = byId<HTMLInputElement>("project-name").value;
    const made = await desktop.team.createProject(name, directory, byId<HTMLTextAreaElement>("project-brief").value);
    await load();
    await select(made.project, made.session);
  } catch (error) {
    warn("project-error", reason(error));
  }
});

desktop.team.onChanged((project, session) => {
  if (project === openProject && session === openSession) void draw();
});

drawNames();
void load().then(async () => {
  const first = teamState.projects[0];
  if (first?.sessions[0]) await select(first.id, first.sessions[0].id);
  // For the [api] labels; it runs only the status commands.
  await desktop.team.refresh();
  await draw();
});
