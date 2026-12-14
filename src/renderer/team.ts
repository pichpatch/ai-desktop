// The Team view: projects and sessions, the chat, and each role's models. A plain script after
// renderer.js, whose helpers it uses. Everything from the main process is shown as text.
declare const team: TeamApi;

// Every function here is checked by `pnpm smoke:team` or by hand.

const MODEL_NAMES: Record<AgentCli, string[]> = {
  claude: ["claude-fable-5-2", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
  codex: ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6-luna"],
  opencode: ["opencode-go/deepseek-v4.1-flash", "opencode-go/hy4-flash", "opencode-go/minimax-m3.1-flash"],
  // Asked from `agy models` when you first choose it.
  agy: [],
};

const DIRECT_ROLES = ["po","tech-lead","design-lead","qa-lead","devops","cybersecurity","dev","qa","design"];

let teamView: TeamView | undefined;
let editing = "";
let dragged = -1;

const chatBox = byId("chat");
const barBox = byId("bar");
const message = byId<HTMLTextAreaElement>("message");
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

/** Shows one of the views; leaving unsaved command changes asks first. */
function showView(name: "team" | "commands" | "clis" | "settings"): void {
  const leaving = !byId("view-commands").hidden && name !== "commands";
  if (leaving && !mayLeaveCommand()) return;
  // Changes you chose to leave are dropped.
  if (leaving) commandText.value = savedText;
  if (name === "commands") void loadCommandFiles();
  if (name === "settings") void drawSettings();
  for (const view of ["team", "commands", "clis", "settings"]) {
    byId(`view-${view}`).hidden = view !== name;
    byId(`tab-${view}`).setAttribute("aria-pressed", String(view === name));
  }
}

/** The project list with a button per session. */
function drawProjects(view: TeamView): void {
  byId("projects").replaceChildren(
    ...view.projects.map((project) => {
      const row = element("li", "");
      const name = element("div", "project-name", project.name);
      name.title = project.directory;
      const sessions = element("div", "sessions");
      for (const session of project.sessions) {
        const open = button(session.replace("session-", "Feature "), () => void request(() => team.openSession(project.id, session)));
        open.setAttribute("aria-current", String(view.open?.project === project.id && view.open.session === session));
        sessions.append(open);
      }
      sessions.append(button("+", () => void request(() => team.createSession(project.id))));
      row.append(name, sessions);
      return row;
    }),
  );
}

/** The chat, keeping the reader's place unless they are at the end. */
function drawChat(view: TeamView): void {
  const atEnd = chatBox.scrollHeight - chatBox.scrollTop - chatBox.clientHeight < 40;
  const entries = (view.open?.chat ?? []).map((entry) => {
    const kind = entry.kind === "notice" ? "notice" : entry.from === "you" ? "you" : "agent";
    const node = element("div", `entry ${kind}`);
    if (kind !== "notice") {
      const who = element("div", "who", entry.model ? `${entry.from} · ${entry.model}` : entry.from);
      if (entry.api) who.append(element("span", "badge", " [api]"));
      node.append(who);
    }
    node.append(element("div", "text", entry.text));
    return node;
  });
  if (!view.open) entries.push(element("div", "entry notice", view.sessionError || "Create a project, or open a feature on the left."));
  chatBox.replaceChildren(...entries);
  if (atEnd) chatBox.scrollTop = chatBox.scrollHeight;
}

/** The line above the message box: what is running, or what waits for you. */
function drawBar(view: TeamView): void {
  const { running, queued = 0, command } = view.open ?? {};
  // A paused command shows Resume above; its cut call needs no second button.
  const waiting = command?.status === "paused" && view.open?.waiting?.msg === command.msg ? undefined : view.open?.waiting;
  const parts: HTMLElement[] = [];
  const act = (label: string, action: TeamAction) => button(label, () => void request(() => team.act(action)));
  if (running) {
    const model = `${running.model.cli} · ${running.model.model}${running.api ? " [api]" : ""}`;
    const more = queued ? `, ${queued} queued` : "";
    parts.push(element("span", "", `${running.role} is working · ${model}${more}`), button("Models", () => edit(running.role)), act("Stop", "stop"));
    const cut = view.open?.interrupt;
    if (cut) parts.push(element("span", "", `${cut.waiting} waiting for ${cut.role}`), act("Interrupt", "interrupt"));
  } else if (waiting) {
    parts.push(element("span", "", waiting.text));
    if (waiting.kind === "limit") parts.push(act("Continue", "continue"));
    if (waiting.kind === "interrupted" || waiting.kind === "problem") parts.push(act("Retry", "retry"));
    if (waiting.kind === "no-model") {
      parts.push(act("Try again", "try-again"), button("Change models", () => edit(waiting.role)));
    }
    parts.push(act("Stop", "stop"));
  } else if (queued) {
    // One agent runs at a time per project folder.
    parts.push(element("span", "", `${queued} waiting for this project folder`), act("Stop", "stop"));
  }
  const target = command?.replyRole ?? view.open?.direct;
  message.placeholder = target ? "Reply to " + target : "Message pm, start with @role, or type / for commands";
  if (command?.replyRole) parts.push(element("span", "", "Reply to " + command.replyRole));
  else if (view.open?.direct) parts.push(element("span", "", "Talking to " + view.open.direct), act("Back to PM", "talk"));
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

/** The commands that match what is typed after "/". */
function drawCommandList(): void {
  const typed = /^\/([a-z0-9-]*)$/.exec(message.value)?.[1];
  const found = typed === undefined ? [] : (teamView?.commands ?? []).filter((c) => c.name.startsWith(typed));
  const list = byId("command-list");
  list.hidden = !found.length;
  list.replaceChildren(
    ...found.map((command) => {
      const row = element("li", "");
      const pick = button(`/${command.name}`, () => {
        message.value = `/${command.name} `;
        message.focus();
        drawCommandList();
      });
      row.append(pick, element("span", command.refused ? "warning" : "small", command.refused ?? command.about));
      return row;
    }),
  );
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
}, 1000);

/** The role list with its dots. */
function drawRoles(view: TeamView): void {
  byId("roles").replaceChildren(
    // Members of the chat first; sorting keeps the usual order within each group.
    ...[...(view.open?.roles ?? [])].sort((a, b) => Number(!!b.member) - Number(!!a.member)).map((role) => {
      const row = element("li", "");
      const direct = DIRECT_ROLES.includes(role.name);
      const open = button("", () => {
        if (!direct) return edit(role.name);
        if (view.open?.command?.replyRole) return message.focus();
        void request(() => team.act("talk", role.name));
        message.focus();
      });
      const { cls, title } = dotOf(role);
      const dot = element("span", `dot ${cls}`);
      dot.title = title;
      open.append(dot, element("span", "", role.name));
      if (role.member) open.append(element("span", "badge", "in chat"));
      if (role.models[0].api) open.append(element("span", "badge", "[api]"));
      const { session } = role;
      if (session?.deadlineAt !== undefined) {
        const left = element("span", "countdown", countdown(session.deadlineAt));
        left.dataset.deadline = String(session.deadlineAt);
        left.title = "time until this session is compacted for being idle";
        open.append(left);
      } else if (session?.percent !== undefined) open.append(element("span", "countdown", `${session.percent}%`));
      open.setAttribute("aria-current", String((view.open?.command?.replyRole ?? view.open?.direct ?? editing) === role.name));
      row.append(open);
      if (direct) row.append(button("Models", () => edit(role.name)));
      return row;
    }),
  );
}

/** Saves a role's list with one entry moved. */
function move(role: RoleView, from: number, to: number): void {
  if (to < 0 || to >= role.models.length || from === to || from < 0) return;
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
  byId("editor-role").textContent = `${role.name}: models, in order`;
  drawSession(role);
  const warning = byId("editor-warning");
  warning.hidden = true;
  const focused = [...document.querySelectorAll("#models li")].indexOf(document.activeElement as Element);
  byId("models").replaceChildren(
    ...role.models.map((model, n) => {
      const row = element("li", "");
      row.tabIndex = 0;
      row.draggable = true;
      row.append(element("div", "", `${model.cli} · ${model.model}${model.account ? ` · ${model.accountName}` : ""}`));
      const facts = [model.effort || "default effort", n === 0 ? "active" : "saved"];
      if (model.api) facts.push("[api]");
      if (model.problem) facts.push(`not available (${model.problem})`);
      if (model.until) facts.push(`not available until ${new Date(model.until).toLocaleTimeString()} (${model.why})`);
      row.append(element("div", "small", facts.join(" · ")));
      const actions = element("div", "row");
      if (n) actions.append(button("Use", () => move(role, n, 0)));
      const remove = button("Remove", () => {
        const rest = role.models.filter((_, i) => i !== n).map(keep);
        void request(() => team.setModels(role.name, rest));
      });
      remove.disabled = role.models.length === 1;
      actions.append(remove);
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

/** The role's session: how full it is, what needs attention, and the two buttons. */
function drawSession(role: RoleView): void {
  const { session } = role;
  const facts = [session ? session.state : "no session yet"];
  if (session?.percent !== undefined) facts.push(`${session.percent}% of its window`);
  const box = byId("session-box");
  box.replaceChildren(element("div", "small", facts.join(" · ")));
  if (session?.alert) box.append(element("div", "warning", session.alert));
  const row = element("div", "row");
  row.append(
    Object.assign(button("Compact", () => void request(() => team.act("compact", role.name))), {
      disabled: role.session?.state === "working" || role.session?.state === "compacting" || !!role.session?.forked,
    }),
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

/** Opens a role's model list. */
function edit(role: string): void {
  editing = role;
  if (teamView) {
    drawRoles(teamView);
    drawEditor(teamView);
  }
}

/** Reads the team again and draws it. */
async function drawTeam(): Promise<void> {
  await request(async () => {
    teamView = await team.view();
    byId("skills-error").textContent = teamView.skillsError;
    headerAccounts = teamView.accounts;
    drawHeader();
    drawAccountChoices("model", teamView.accounts);
    drawProjects(teamView);
    drawChat(teamView);
    drawSteps(teamView);
    drawBar(teamView);
    drawCommandList();
    drawRoles(teamView);
    drawTopics(teamView);
    drawEditor(teamView);
    byId<HTMLButtonElement>("composer").querySelector("button")!.disabled = !teamView.open;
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
byId("tab-team").addEventListener("click", () => showView("team"));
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

/** Sends the message box; it is kept when sending fails. */
function sendMessage(): void {
  const text = message.value;
  if (!teamView?.open || !text.trim()) return;
  void request(async () => {
    await team.send(text);
    message.value = "";
    drawCommandList();
    chatBox.scrollTop = chatBox.scrollHeight;
  });
}

byId("composer").addEventListener("submit", (event) => {
  event.preventDefault();
  sendMessage();
});
message.addEventListener("input", drawCommandList);
message.addEventListener("keydown", (event) => {
  // While a Thai or other input method is composing, Enter belongs to it.
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  sendMessage();
});

// The Team view and Settings each have a form that adds a model; `form` is its prefix of ids.
type ModelForm = "model" | "defaults";

let agyModels: string[] = [];

/** The accounts that can run what the form holds now, after "your sign-in". */
function drawAccountChoices(form: ModelForm, accounts: AccountView[]): void {
  const cli = byId<HTMLSelectElement>(`${form}-cli`).value;
  const provider = byId<HTMLInputElement>(`${form}-name`).value.trim().split("/")[0];
  const select = byId<HTMLSelectElement>(`${form}-account`);
  const chosen = select.value;
  const fitting = accounts.filter((a) => a.cli === cli && (cli !== "opencode" || a.provider === provider));
  select.replaceChildren(new Option("your sign-in", ""), ...fitting.map((a) => new Option(a.name, a.id)));
  select.value = fitting.some((a) => a.id === chosen) ? chosen : "";
}

/** Suggests model names for the chosen AI; agy's come from your plan. */
async function suggestModels(form: ModelForm): Promise<void> {
  const cli = byId<HTMLSelectElement>(`${form}-cli`).value as AgentCli;
  if (cli === "agy" && !agyModels.length) agyModels = await team.agyModels();
  const names = cli === "agy" ? agyModels : MODEL_NAMES[cli];
  // The choice may have changed while agy answered.
  if (byId<HTMLSelectElement>(`${form}-cli`).value !== cli) return;
  byId(`${form}-names`).replaceChildren(...names.map((name) => Object.assign(document.createElement("option"), { value: name })));
}

/** The model the form holds, or nothing after saying what is wrong with it. */
function typedModel(form: ModelForm): ModelChoice | undefined {
  const added = keep({
    cli: byId<HTMLSelectElement>(`${form}-cli`).value as AgentCli,
    model: byId<HTMLInputElement>(`${form}-name`).value.trim(),
    effort: byId<HTMLSelectElement>(`${form}-effort`).value,
    account: byId<HTMLSelectElement>(`${form}-account`).value,
  });
  if (/^[A-Za-z0-9][A-Za-z0-9._/:-]{0,99}$/.test(added.model)) return added;
  alert("A model name has letters, digits and . _ / : - only.");
  return undefined;
}

/** Keeps a form's suggestions and accounts matching its AI and model. */
function wireModelForm(form: ModelForm): void {
  const accounts = () => drawAccountChoices(form, headerAccounts);
  byId(`${form}-cli`).addEventListener("change", () => {
    // agy's model names carry their own effort.
    if (byId<HTMLSelectElement>(`${form}-cli`).value === "agy") byId<HTMLSelectElement>(`${form}-effort`).value = "";
    accounts();
    void request(() => suggestModels(form));
  });
  byId(`${form}-name`).addEventListener("input", accounts);
  accounts();
  void request(() => suggestModels(form));
}

byId("model-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const role = teamView?.open?.roles.find((r) => r.name === editing);
  const added = role && typedModel("model");
  if (!role || !added) return;
  if (!MODEL_NAMES[added.cli].includes(added.model) && !teamView?.open?.roles.some(r => r.models.some(m => m.cli === added.cli && m.model === added.model)) &&
      !confirm("New model. Confirm this provider is cleared to receive project content before adding it.")) return;
  void request(async () => {
    await team.setModels(role.name, [...role.models.map(keep), added]);
    byId<HTMLInputElement>("model-name").value = "";
    // The next model is on your own sign-in unless you choose to pay again.
    byId<HTMLSelectElement>("model-account").value = "";
  });
});

wireModelForm("model");
void drawTeam();
