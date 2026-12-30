// The Settings screen: API-key accounts, your own roles, the models new features start with, the skills folder and
// the skills folder. A plain script after team.js, whose helpers it uses. Everything from the main
// process is shown as text, and a typed key is sent once and never comes back.

// Every function here is checked by `pnpm smoke:team` or by hand.

// No real key of these has been tried, and their variable names are the least certain.
const UNTESTED: AgentCli[] = ["opencode", "agy"];

let settingsView: SettingsView | undefined;

const accountCli = byId<HTMLSelectElement>("account-cli");
const accountProvider = byId<HTMLSelectElement>("account-provider");

/** The accounts, by name and AI only. */
function drawAccounts(view: SettingsView): void {
  const rows = view.accounts.map((account) => {
    const row = element("li", "");
    const facts = [account.cli, account.provider, UNTESTED.includes(account.cli) ? "untested" : ""].filter(Boolean);
    const remove = button("Remove", () => {
      if (confirm(`Remove the account ${account.name}? Models that use it stop working.`)) void request(() => team.removeAccount(account.id));
    });
    row.append(element("span", "", account.name), element("span", "small", facts.join(" · ")), remove);
    return row;
  });
  byId("accounts").replaceChildren(...(rows.length ? rows : [element("li", "small", "No accounts. Roles use your own sign-ins.")]));
}

const roleForm = byId<HTMLFormElement>("role-form");
const roleName = byId<HTMLInputElement>("role-name");
const roleSkill = byId<HTMLTextAreaElement>("role-skill");
const roleDocs = byId<HTMLTextAreaElement>("role-docs");
/** The role in the form, "" while the form makes a new one. */
let editedRole = "";
/** The form's words as last filled or saved, to know whether leaving would lose something. */
let filled = "";
type SettingsPage = "accounts" | "roles" | "role" | "skills" | "web";
let settingsPage: SettingsPage = "accounts";

/** The sub-agent rows as last filled or saved. */
let agentsFilled = "[]";

/** The models a sub-agent can name, by the CLI that runs them. agy takes no sub-agents. */
const subModels = (): string[] => Object.values(SOURCES).filter((source) => source.cli !== "agy").flatMap((source) => source.names.map((name) => `${source.cli}|${name}`));

function agentRows(): SubAgent[] {
  return [...byId("agent-list").children].map((row) => {
    const value = (name: string) => row.querySelector<HTMLInputElement>(`[data-part=${name}]`)!.value;
    const [cli, model] = value("model").split("|");
    return { name: value("name"), when: value("when"), prompt: value("prompt"), ...(model ? { model: { cli: cli as AgentCli, model } } : {}) };
  });
}

function agentRow(agent: SubAgent): HTMLElement {
  const row = element("li", "sub-agent");
  const field = <T extends HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(node: T, part: string, label: string): T => {
    node.dataset.part = part;
    node.setAttribute("aria-label", label);
    return node;
  };
  const name = field(document.createElement("input"), "name", "Sub-agent name");
  name.placeholder = "name";
  name.maxLength = 30;
  name.value = agent.name;
  const when = field(document.createElement("input"), "when", "When to use it");
  when.placeholder = "When the role should use it";
  when.maxLength = 300;
  when.value = agent.when;
  const model = field(document.createElement("select"), "model", "Sub-agent model");
  const saved = agent.model ? `${agent.model.cli}|${agent.model.model}` : "";
  const choices = subModels();
  if (saved && !choices.includes(saved)) choices.push(saved);
  model.append(new Option("Same model as the role", ""), ...choices.map((choice) => new Option(choice.replace("|", " · "), choice)));
  model.value = saved;
  const prompt = field(document.createElement("textarea"), "prompt", "Sub-agent instructions");
  prompt.rows = 3;
  prompt.placeholder = "What it does and what it reports";
  prompt.maxLength = 4000;
  prompt.value = agent.prompt;
  const head = element("div", "line");
  head.append(name, model, button("Remove", () => row.remove()));
  row.append(head, when, prompt);
  return row;
}

/** Puts a role's saved sub-agents in the rows. */
function fillAgents(list: SubAgent[]): void {
  byId("agent-list").replaceChildren(...list.map(agentRow));
  agentsFilled = JSON.stringify(agentRows());
  byId("agent-note").textContent = "";
}

const formWords = (): string => JSON.stringify([roleName.value, roleSkill.value, roleDocs.value]);

/** Whether the role form may be left; asks when that would lose changes. */
function mayLeaveRole(): boolean {
  return settingsPage !== "role" || (formWords() === filled && JSON.stringify(agentRows()) === agentsFilled) || confirm("Leave without saving your changes?");
}

/** Puts a role in the form, or empties it for a new one. A built-in role keeps its name. */
function fillRole(role?: SettingsView["roleTexts"][number]): void {
  editedRole = role?.name ?? "";
  roleName.value = editedRole;
  roleName.readOnly = !!role?.builtIn;
  roleSkill.value = role?.skill ?? "";
  roleDocs.value = role?.docs ?? "";
  filled = formWords();
  byId("role-title").textContent = role ? editedRole : "New role";
  byId("role-save").textContent = role ? "Save role" : "Create role";
  byId("role-models").hidden = !role;
  byId("role-agents").hidden = !role;
  fillAgents((role && settingsView?.subAgents[role.name]) || []);
  byId("role-error").textContent = "";
}

/** Marks the page that is open in the left menu. */
function markMenu(): void {
  for (const item of document.querySelectorAll<HTMLButtonElement>("#settings-menu button")) {
    const here = settingsPage === "role" ? item.dataset.role === editedRole && !!editedRole : item.dataset.page === settingsPage;
    item.setAttribute("aria-current", String(here));
  }
}

/** Shows one page of General; `role` is the one to edit, or none for a new role. */
function showSettings(page: SettingsPage, role?: string): void {
  if (!mayLeaveRole()) return;
  settingsPage = page;
  if (page === "role") fillRole(settingsView?.roleTexts.find((r) => r.name === role));
  const sections = { accounts: "settings-accounts", roles: "settings-roles", role: "settings-role", skills: "settings-index", web: "settings-web" };
  for (const [name, id] of Object.entries(sections)) byId(id).hidden = name !== page;
  markMenu();
  if (page === "role" && settingsView) drawDefaults(settingsView);
  if (page === "skills") void openCatalog();
  if (page === "web") {
    void request(async () => drawWeb(await desktop.web()));
    void request(async () => drawComputer(await desktop.computer()));
  }
}

/** Every role in the menu and on the Roles page; your own can also be removed. */
function drawRoleList(view: SettingsView): void {
  byId("role-menu").replaceChildren(
    ...view.roleTexts.map((role) => {
      const open = button(role.name, () => showSettings("role", role.name));
      open.dataset.role = role.name;
      const row = element("li", "");
      row.append(open);
      return row;
    }),
  );
  const rows = view.roleTexts.map((role) => {
    const row = element("li", "");
    const edit = button("Edit", () => showSettings("role", role.name));
    row.append(element("span", "", role.name), element("span", "small", role.builtIn ? "built in" : "yours"), edit);
    if (role.builtIn) return row;
    const remove = button("Delete", () => {
      if (!confirm(`Delete the role ${role.name}? Its skill and its sessions in every feature are removed. Its files in your projects stay.`)) return;
      void request(async () => {
        byId("roles-error").textContent = await team.removeRole(role.name);
      });
    });
    row.append(remove);
    return row;
  });
  byId("own-roles").replaceChildren(...rows);
  markMenu();
}

/** The lines only one side has, "- " for the app's and "+ " for the skills folder's. */
function changedLines(before: string, after: string): string {
  const a = before.split("\n");
  const b = after.split("\n");
  // The longest common run of lines from each pair of positions to the ends.
  const same = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) same[i][j] = a[i] === b[j] ? same[i + 1][j + 1] + 1 : Math.max(same[i + 1][j], same[i][j + 1]);
  }
  const lines: string[] = [];
  for (let i = 0, j = 0; i < a.length || j < b.length; ) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
    } else if (j >= b.length || (i < a.length && same[i + 1][j] >= same[i][j + 1])) lines.push(`- ${a[i++]}`);
    else lines.push(`+ ${b[j++]}`);
  }
  return lines.join("\n");
}

/** The roles Sync would replace, each with its changed lines and a tick to leave it out. */
function drawSync(changes: SyncChange[]): void {
  byId("sync-panel").hidden = false;
  byId("sync-apply").hidden = !changes.length;
  byId("sync-note").textContent = changes.length
    ? "These roles and commands differ from the skills folder. Replacing one loses your own edits to it. Lines with - are the app's and go; lines with + come in."
    : "The built-in roles and the commands already match the skills folder.";
  byId("sync-list").replaceChildren(
    ...changes.map(({ role, parts }) => {
      const row = element("li", "");
      const tick = document.createElement("input");
      tick.type = "checkbox";
      tick.checked = true;
      tick.value = role;
      const label = element("label", "");
      label.append(tick, ` ${role}`);
      const details = element("details", "");
      details.append(element("summary", "small", parts.map((p) => ({ docs: "Documents", skill: "Skill", command: "Command" })[p.part]).join(" and ")));
      for (const part of parts) details.append(element("pre", "", changedLines(part.before, part.after)));
      row.append(label, details);
      return row;
    }),
  );
}

/** Saves one role's list for new features. */
function saveDefaults(role: string, models: ModelChoice[]): void {
  void request(() => team.setDefaultModels(role, models));
}

/** The models a new feature gives the role on the page, first one used first. */
function drawDefaults(view: SettingsView): void {
  const role = editedRole;
  const models = view.models[role] ?? [];
  const moved = (from: number, to: number) => {
    const next = models.map(keep);
    next.splice(to, 0, ...next.splice(from, 1));
    saveDefaults(role, next);
  };
  byId("defaults").replaceChildren(
    ...models.map((model, n) => {
      const row = element("li", "");
      const name = model.account ? ` · ${view.accounts.find((a) => a.id === model.account)?.name ?? "missing account"}` : "";
      row.append(element("span", "", `${place(n)}: ${model.cli} · ${model.model}${name}`), element("span", "small", model.effort || "default effort"));
      const up = button("Up", () => moved(n, n - 1));
      up.disabled = n === 0;
      const down = button("Down", () => moved(n, n + 1));
      down.disabled = n === models.length - 1;
      const remove = button("Remove", () => saveDefaults(role, models.filter((_, i) => i !== n).map(keep)));
      remove.disabled = models.length === 1;
      row.append(up, down, remove);
      return row;
    }),
  );
}

/** Reads the settings again and draws them; what you are typing in the forms is kept. */
async function drawSettings(): Promise<void> {
  await request(async () => {
    settingsView = await team.settings();
    drawAccounts(settingsView);
    drawRoleList(settingsView);
    drawDefaults(settingsView);
    byId("settings-folder").textContent = settingsView.skillsFolder;
    drawAccountChoices("defaults", settingsView.accounts);
  });
}

roleForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void request(async () => {
    const name = roleName.value.trim();
    const why = await team.saveRole(name, roleSkill.value, roleDocs.value, editedRole);
    if (why) return void (byId("role-error").textContent = why);
    filled = formWords();
    await drawSettings();
    showSettings("role", name);
  });
});
byId("agent-add").addEventListener("click", () => {
  byId("agent-list").append(agentRow({ name: "", when: "", prompt: "" }));
});
byId("agent-save").addEventListener("click", () => {
  void request(async () => {
    const why = await team.setSubAgents(editedRole, agentRows());
    byId("agent-note").textContent = why || "Saved.";
    if (why) return;
    agentsFilled = JSON.stringify(agentRows());
    await drawSettings();
  });
});
byId("role-cancel").addEventListener("click", () => showSettings("roles"));
byId("role-add").addEventListener("click", () => showSettings("role"));
for (const item of document.querySelectorAll<HTMLButtonElement>("#settings-menu > button")) {
  item.addEventListener("click", () => showSettings(item.dataset.page as SettingsPage));
}
byId("sync").addEventListener("click", () => void request(async () => drawSync(await team.syncChanges())));
byId("sync-cancel").addEventListener("click", () => (byId("sync-panel").hidden = true));
byId("sync-apply").addEventListener("click", () => {
  const roles = [...document.querySelectorAll<HTMLInputElement>("#sync-list input:checked")].map((tick) => tick.value);
  if (!roles.length || !confirm(`Replace ${roles.join(", ")} with the skills folder's? Your edits to ${roles.length === 1 ? "it" : "them"} are lost.`)) return;
  void request(async () => {
    await team.sync(roles);
    byId("sync-panel").hidden = true;
  });
});
accountCli.addEventListener("change", () => (accountProvider.hidden = accountCli.value !== "opencode"));
byId("account-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const name = byId<HTMLInputElement>("account-name");
  const key = byId<HTMLInputElement>("account-key");
  void request(async () => {
    const why = await team.addAccount(name.value, accountCli.value as AgentCli, key.value, accountProvider.value);
    byId("account-error").textContent = why;
    if (why) return;
    name.value = "";
    key.value = "";
  });
});
byId("defaults-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const added = typedModel("defaults");
  const role = editedRole;
  if (!added || !settingsView) return;
  if ((settingsView.models[role] ?? []).length >= MAX_AGENTS) return alert(`${role} already has a primary agent and ${MAX_AGENTS - 1} fallbacks. Remove one first.`);
  saveDefaults(role, [...(settingsView.models[role] ?? []).map(keep), added]);
  byId<HTMLInputElement>("defaults-name").value = "";
  byId<HTMLSelectElement>("defaults-account").value = "";
});
byId("settings-change").addEventListener("click", () => void request(() => team.chooseSkillsFolder()));
// The one button of the top bar: Settings in the centre, and back to the chat.
/** Whether the team can be opened in a browser, and the button that changes it. */
function drawWeb(web: WebView): void {
  byId("web-state").textContent = web.on ? `On, at ${web.address}` : "Off";
  byId("web-switch").textContent = web.on ? "Turn off" : "Turn on";
  byId("web-switch").dataset.on = String(web.on);
  byId("web-open").hidden = !web.on;
  byId("web-problem").textContent = web.problem;
}
byId("web-switch").addEventListener("click", () => {
  const on = byId("web-switch").dataset.on !== "true";
  void request(async () => drawWeb(await desktop.setWeb(on)));
});
byId("web-open").addEventListener("click", () => void request(() => desktop.openWeb()));

function drawComputer(view: ComputerView): void {
  byId<HTMLInputElement>("computer-awake").checked = view.awake;
  byId<HTMLInputElement>("computer-sign-in").checked = view.signIn;
  byId("computer-sign-in-line").hidden = !view.canSignIn;
}
for (const [id, name] of [["computer-awake", "awake"], ["computer-sign-in", "signIn"]] as const) {
  byId<HTMLInputElement>(id).addEventListener("change", async () => {
    const problem = byId("computer-problem");
    problem.textContent = "";
    try {
      drawComputer(await desktop.setComputer(name, byId<HTMLInputElement>(id).checked));
    } catch (error) {
      problem.textContent = String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']*': (Error: )?/, "");
      // The box shows what is true, not what was pressed.
      drawComputer(await desktop.computer());
    }
  });
}

byId("tab-settings").addEventListener("click", () => showView(byId("page-settings").hidden ? "settings" : "team"));
team.onChanged(() => {
  if (!byId("page-settings").hidden && !byId("view-settings").hidden) void drawSettings();
});
// A run used some of a limit, or hit it.
team.onRunEnded(() => void check());
wireModelForm("defaults");
