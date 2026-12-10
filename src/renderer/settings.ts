// The Settings screen: API-key accounts, the models new features start with, the skills folder and
// the skill index. A plain script after team.js, whose helpers it uses. Everything from the main
// process is shown as text, and a typed key is sent once and never comes back.

// Every function here is checked by `pnpm smoke:team` or by hand.

// No real key of these has been tried, and their variable names are the least certain.
const UNTESTED: AgentCli[] = ["opencode", "agy"];

let settingsView: SettingsView | undefined;

const accountCli = byId<HTMLSelectElement>("account-cli");
const accountProvider = byId<HTMLSelectElement>("account-provider");
const defaultsRole = byId<HTMLSelectElement>("defaults-role");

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

/** Saves one role's list for new features. */
function saveDefaults(role: string, models: ModelChoice[]): void {
  void request(() => team.setDefaultModels(role, models));
}

/** The chosen role's models for new features, first one used first. */
function drawDefaults(view: SettingsView): void {
  if (!defaultsRole.options.length) defaultsRole.replaceChildren(...view.roles.map((role) => new Option(role, role)));
  const role = defaultsRole.value;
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
      row.append(element("span", "", `${model.cli} · ${model.model}${name}`), element("span", "small", model.effort || "default effort"));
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

/** A checkbox for each plugin that has skills. */
function drawPlugins(view: SettingsView): void {
  const rows = view.plugins.map((plugin) => {
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = plugin.shown;
    box.addEventListener("change", () => void request(() => team.setPluginShown(plugin.key, box.checked)));
    label.append(box, element("span", "", plugin.name));
    label.title = plugin.key;
    const row = element("li", "");
    row.append(label);
    return row;
  });
  byId("plugins").replaceChildren(...(rows.length ? rows : [element("li", "small", "No enabled plugin has skills.")]));
}

/** Reads the settings again and draws them; what you are typing in the forms is kept. */
async function drawSettings(): Promise<void> {
  await request(async () => {
    settingsView = await team.settings();
    drawAccounts(settingsView);
    drawDefaults(settingsView);
    drawPlugins(settingsView);
    byId("settings-folder").textContent = settingsView.skillsFolder;
    drawAccountChoices("defaults", settingsView.accounts);
  });
}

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
defaultsRole.addEventListener("change", () => settingsView && drawDefaults(settingsView));
byId("defaults-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const added = typedModel("defaults");
  const role = defaultsRole.value;
  if (!added || !settingsView) return;
  saveDefaults(role, [...(settingsView.models[role] ?? []).map(keep), added]);
  byId<HTMLInputElement>("defaults-name").value = "";
  byId<HTMLSelectElement>("defaults-account").value = "";
});
byId("settings-change").addEventListener("click", () => void request(() => team.chooseSkillsFolder()));
byId("tab-settings").addEventListener("click", () => showView("settings"));
team.onChanged(() => {
  if (!byId("view-settings").hidden) void drawSettings();
});
// A run used some of a limit, or hit it.
team.onRunEnded(() => void check());
wireModelForm("defaults");
