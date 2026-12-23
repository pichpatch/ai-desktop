// The Skill index: the official skills in a table you can search and sort, to install, read and
// give to roles. A plain script after settings.js, whose helpers it uses. Everything read from a
// repository is shown as text.

// Every function here is checked by `pnpm smoke:team`.

type SkillSort = "name" | "madeFor" | "source" | "installed" | "applied";

const skillRows = byId("skill-rows");
const skillDialog = byId<HTMLDialogElement>("skill-detail");
/** The element the list scrolls in. */
const skillScroll = byId("skill-list");
/** How many rows are drawn at first, and added each time you reach the end. */
const SKILL_STEP = 25;
let skillShown = SKILL_STEP;
let catalog: CatalogView | undefined;
let skillSort: { by: SkillSort; down: boolean } = { by: "name", down: false };
/** The skill that is open above the table. */
let openSkill = "";
/** The commit of the text shown for it. */
let openCommit = "";
// The commit of each skill whose text you have read, kept after its details close.
const readCommits = new Map<string, string>();
/** The commit of the text you read for a skill, so the main process refuses to install a newer one; none when it is not open. */
const readCommit = (id: string): string | undefined => readCommits.get(id);
/** The skill whose text is in the editor, and that text as saved. */
let edited_ = { id: "", saved: "" };
const skillEdit = byId<HTMLTextAreaElement>("skill-edit");
/** The skill whose replace list is shown, and that list as saved. */
let listed_ = { id: "", saved: "" };
const textDirty = (): boolean => !!edited_.id && edited_.id === openSkill && skillEdit.value !== edited_.saved;
const listDirty = (): boolean => !!listed_.id && listed_.id === openSkill && JSON.stringify(pairsShown()) !== listed_.saved;
const skillDirty = (): boolean => textDirty() || listDirty();

/** The replace list as it stands in the window; a row left wholly empty is none. */
function pairsShown(): Replacement[] {
  return [...document.querySelectorAll<HTMLElement>("#skill-pair-rows li")]
    .map((row) => ({ key: row.querySelector<HTMLInputElement>(".pair-key")!.value, value: row.querySelector<HTMLInputElement>(".pair-value")!.value }))
    .filter((pair) => pair.key || pair.value);
}

/** One row of the replace list. */
function pairRow(pair: Replacement): HTMLElement {
  const row = element("li", "");
  const field = (name: "key" | "value", label: string) => {
    const input = document.createElement("input");
    input.className = `pair-${name}`;
    input.value = pair[name];
    input.placeholder = label;
    input.setAttribute("aria-label", label);
    input.maxLength = name === "key" ? 200 : 1000;
    return input;
  };
  row.append(
    field("key", "Key, for example ${CLAUDE_SKILL_DIR}"),
    field("value", "Value, for example {BASE}/…"),
    button("Remove", () => {
      row.remove();
      drawSkillKeys();
    }),
  );
  row.addEventListener("change", drawSkillKeys);
  return row;
}

/** The keys found in the open skill. */
let found_: Replacement[] = [];

/** A button for each found key the list does not have yet. */
function drawSkillKeys(): void {
  const have = new Set(pairsShown().map((pair) => pair.key));
  const left = found_.filter((pair) => !have.has(pair.key));
  byId("skill-suggestions").replaceChildren(
    ...(left.length ? [element("span", "", "Found in this skill, press to add:")] : []),
    ...left.map((pair) =>
      button(pair.key, () => {
        const row = pairRow(pair);
        byId("skill-pair-rows").append(row);
        drawSkillKeys();
        // With no value known, that is what is left to type.
        row.querySelector<HTMLInputElement>(pair.value ? ".pair-key" : ".pair-value")!.focus();
      }),
    ),
  );
}
/** The skills being installed or removed now. */
const skillBusy = new Set<string>();

const appliedText = (skill: CatalogSkill): string => skill.applied.map((a) => (a.ai === "any" ? a.role : `${a.role} · ${a.ai}`)).join(", ");

/** Grey bars in the shape of the rows, while the list is read. */
function drawSkeleton(): void {
  skillRows.replaceChildren(
    ...Array.from({ length: 8 }, (_, n) => {
      const row = element("tr", "skeleton");
      for (const width of [70, 95, 50, 80, 60, 40, 60]) {
        const bone = element("span", "bone");
        bone.style.width = `${width - (n % 3) * 8}%`;
        const cell = element("td", "");
        cell.append(bone);
        row.append(cell);
      }
      return row;
    }),
  );
}

/** An error without the words IPC puts before it. */
const skillError = (error: unknown): string =>
  error instanceof Error ? error.message.replace(/^Error invoking[^:]*: (Error: )?/, "") : String(error);

/** Installs or removes one skill; its button says so while it runs. */
async function changeSkill(id: string, run: () => Promise<void>): Promise<void> {
  if (skillBusy.has(id)) return;
  skillBusy.add(id);
  drawSkills();
  byId("skill-error").textContent = "";
  byId("skill-apply-error").textContent = "";
  try {
    await run();
    catalog = await team.catalog(false);
  } catch (error) {
    byId(skillDialog.open ? "skill-apply-error" : "skill-error").textContent = skillError(error);
  }
  skillBusy.delete(id);
  drawSkills();
  // The open skill is read again: its text and who has it may have changed.
  if (openSkill === id) void showSkill(id);
}

/** What downloading a plugin brings, for the question asked first. */
const pluginNote = (plugin: NonNullable<CatalogSkill["plugin"]>): string =>
  `its whole plugin (${plugin.files} files, ${plugin.scripts} of them scripts or programs a role may run with full permissions)`;

/** The rows that match the search, in the chosen order. */
function drawSkills(): void {
  if (!catalog) return;
  const words = byId<HTMLInputElement>("skill-search").value.trim().toLowerCase();
  const { by, down } = skillSort;
  const key = (s: CatalogSkill): string => (by === "installed" ? (s.installed ? "0" : "1") : by === "applied" ? appliedText(s) || "~" : s[by]);
  const made = byId<HTMLSelectElement>("skill-made").value;
  const status = byId<HTMLSelectElement>("skill-status").value;
  const found = catalog.skills
    .filter((s) => !made || s.madeFor === made)
    .filter((s) => !status || s.installed === (status === "installed"))
    .filter((s) => !words || `${s.name} ${s.about} ${s.source}`.toLowerCase().includes(words))
    .sort((a, b) => (key(a).localeCompare(key(b)) || a.name.localeCompare(b.name)) * (down ? -1 : 1));
  for (const head of document.querySelectorAll<HTMLButtonElement>("#skill-table th button")) {
    head.parentElement!.setAttribute("aria-sort", head.dataset.sort === by ? (down ? "descending" : "ascending") : "none");
  }
  const shown = found.slice(0, skillShown);
  byId("skill-note").textContent =
    `Showing ${shown.length} of ${found.length} matching; ${catalog.skills.length} skills, ${catalog.skills.filter((s) => s.installed).length} installed`;
  skillRows.replaceChildren(
    ...shown.map((skill) => {
      const row = element("tr", "");
      const cell = (...nodes: (Node | string)[]) => {
        const td = element("td", "");
        td.append(...nodes);
        row.append(td);
      };
      const open = button(skill.name, () => void showSkill(skill.id));
      open.className = "open";
      cell(open);
      const about = element("div", "", skill.about);
      about.title = skill.about;
      cell(about);
      cell(skill.madeFor);
      cell(skill.source);
      cell(element("span", skill.installed ? "installed" : "small", skill.installed ? "Installed" : "Not installed"));
      cell(...skill.applied.map((a) => element("span", "tag", a.ai === "any" ? a.role : `${a.role} · ${a.ai}`)));
      const busy = skillBusy.has(skill.id);
      const change = button(busy ? "Working…" : skill.installed ? "Uninstall" : "Install", () => {
        if (skill.installed) {
          const used = skill.applied.length ? ` It is taken from ${appliedText(skill)}.` : "";
          if (confirm(`Uninstall ${skill.name}? Its downloaded files and your changes to it are removed.${used}`)) void changeSkill(skill.id, () => team.uninstallSkill(skill.id));
        } else if (!skill.plugin || confirm(`Install ${skill.name}? This also downloads ${pluginNote(skill.plugin)}.`)) {
          // Once it is there, choose who gets it.
          void changeSkill(skill.id, () => team.installSkill(skill.id, readCommit(skill.id))).then(() => {
            if (catalog?.skills.find((s) => s.id === skill.id)?.installed) void showSkill(skill.id);
          });
        }
      });
      change.disabled = busy;
      if (skill.installed) cell(button("Apply…", () => void showSkill(skill.id)), " ", change);
      else cell(change);
      return row;
    }),
  );
}

/** Who gets the open skill, each with a button to take it back. */
function drawApplied(): void {
  const skill = catalog?.skills.find((s) => s.id === openSkill);
  if (!skill) return;
  byId("skill-apply").hidden = !skill.installed;
  byId("skill-applied").replaceChildren(
    ...(skill.installed
      ? skill.applied.map((a) => {
          const item = element("li", "");
          const label = a.ai === "any" ? a.role : `${a.role} · ${a.ai}`;
          const remove = button("×", () => void changeSkill(skill.id, () => team.applySkill(skill.id, a.role, a.ai, false)));
          remove.setAttribute("aria-label", `Remove from ${label}`);
          remove.title = `Remove from ${label}`;
          item.append(element("span", "", label), remove);
          return item;
        })
      : [element("li", "small", "Install it to give it to a role.")]),
  );
}

/** The text to read, or once installed to edit, with what it may name. */
function showText(skill: CatalogSkill, preview: SkillPreview): void {
  byId("skill-text").textContent = preview.text;
  byId("skill-text").hidden = skill.installed;
  byId("skill-editor").hidden = !skill.installed;
  if (!skill.installed) return;
  if (!listDirty()) {
    byId("skill-pair-rows").replaceChildren(...preview.replacements.map(pairRow));
    listed_ = { id: skill.id, saved: JSON.stringify(pairsShown()) };
  }
  found_ = preview.suggestions;
  drawSkillKeys();
  if (textDirty()) return;
  skillEdit.value = preview.text;
  // The browser may change line ends, so what it holds is what counts as saved.
  edited_ = { id: skill.id, saved: skillEdit.value };
  byId("skill-edited").textContent = preview.edited ? "Your own version" : "As downloaded";
  byId<HTMLButtonElement>("skill-reset").disabled = !preview.edited;
  byId("skill-parameters").replaceChildren(...preview.parameters.map((p) => element("li", "", `${p.name}: ${p.value}`)));
}

/** Saves the editor's words, or with "" goes back to the original. */
async function saveSkillText(text: string): Promise<void> {
  const id = openSkill;
  // Not dirty from here, so the text is read again once saved.
  const before = edited_;
  edited_ = { id: "", saved: "" };
  await changeSkill(id, async () => {
    try {
      await team.editSkill(id, text);
    } catch (error) {
      // What you wrote stays in the editor.
      edited_ = before;
      throw error;
    }
  });
}

/** Opens a skill over the table: its whole text, its files and who gets it. */
async function showSkill(id: string): Promise<void> {
  openSkill = id;
  const skill = catalog?.skills.find((s) => s.id === id);
  if (!skill) return;
  if (!skillDialog.open) {
    byId("skill-apply-error").textContent = "";
    byId("skill-saved").textContent = "";
    for (const box of document.querySelectorAll<HTMLInputElement>("#skill-roles input")) box.checked = false;
    skillDialog.showModal();
  }
  byId("skill-title").textContent = skill.name;
  byId("skill-plugin").textContent = !skill.plugin
    ? ""
    : skill.plugin.downloaded
      ? "Its whole plugin is downloaded."
      : `Install also downloads ${pluginNote(skill.plugin)}.`;
  byId("skill-plugin-get").hidden = !skill.installed || !skill.plugin || skill.plugin.downloaded;
  // Words you have not saved stay while the same skill is read again.
  if (!skillDirty()) {
    edited_ = { id: "", saved: "" };
    listed_ = { id: "", saved: "" };
    byId("skill-text").textContent = "Reading…";
    byId("skill-text").hidden = false;
    byId("skill-editor").hidden = true;
  }
  byId("skill-files").textContent = "";
  byId("skill-warning").textContent = "";
  openCommit = "";
  const ticked = new Set([...document.querySelectorAll<HTMLInputElement>("#skill-roles input:checked")].map((box) => box.value));
  byId("skill-roles").replaceChildren(
    ...(settingsView?.roles ?? []).map((role) => {
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = role;
      box.checked = ticked.has(role);
      const label = element("label", "");
      label.append(box, role);
      return label;
    }),
  );
  drawApplied();
  try {
    const preview = await team.skillPreview(id);
    if (openSkill !== id) return;
    openCommit = preview.commit;
    if (preview.commit) readCommits.set(id, preview.commit);
    showText(skill, preview);
    byId("skill-files").textContent = `${preview.files.length} files from ${skill.source}`;
    byId("skill-warning").textContent = preview.scripts.length
      ? `It has ${preview.scripts.length} script(s) a role may run with full permissions: ${preview.scripts.slice(0, 5).join(", ")}${preview.scripts.length > 5 ? "…" : ""}`
      : "";
  } catch (error) {
    if (openSkill === id) byId("skill-text").textContent = error instanceof Error ? error.message : String(error);
  }
}

/** Reads the list, with the skeleton while it does. `refresh` reads the repositories again. */
async function openCatalog(refresh = false): Promise<void> {
  // Read again each time, for roles renamed since; the skeleton only when there is nothing to show.
  if (!catalog || refresh) {
    drawSkeleton();
    byId("skill-note").textContent = "Reading the official repositories…";
  }
  byId("skill-error").textContent = "";
  byId<HTMLButtonElement>("skill-refresh").disabled = true;
  try {
    catalog = await team.catalog(refresh);
    byId("skill-error").textContent = catalog.why;
    drawSkills();
    // Roles may have been renamed or the list read anew since the panel was opened.
    if (openSkill) void showSkill(openSkill);
  } catch (error) {
    skillRows.replaceChildren();
    byId("skill-note").textContent = "";
    byId("skill-error").textContent = error instanceof Error ? error.message : String(error);
  }
  byId<HTMLButtonElement>("skill-refresh").disabled = false;
}

/** Draws from the first rows again, for a new search, filter or order. */
function redrawSkills(): void {
  skillShown = SKILL_STEP;
  skillScroll.scrollTop = 0;
  drawSkills();
}

byId("skill-search").addEventListener("input", redrawSkills);
byId("skill-made").addEventListener("change", redrawSkills);
byId("skill-status").addEventListener("change", redrawSkills);
skillScroll.addEventListener("scroll", () => {
  if (byId("settings-index").hidden || skillShown >= (catalog?.skills.length ?? 0)) return;
  if (skillScroll.scrollTop + skillScroll.clientHeight < skillScroll.scrollHeight - 300) return;
  skillShown += SKILL_STEP;
  drawSkills();
});
byId("skill-refresh").addEventListener("click", () => void openCatalog(true));
const mayLeaveSkill = (): boolean => !skillDirty() || confirm("Close without saving your changes?");
byId("skill-close").addEventListener("click", () => mayLeaveSkill() && skillDialog.close());
// Escape asks too.
skillDialog.addEventListener("cancel", (event) => {
  if (!mayLeaveSkill()) event.preventDefault();
});
byId("skill-plugin-get").addEventListener("click", () => {
  const skill = catalog?.skills.find((s) => s.id === openSkill);
  if (skill?.plugin && confirm(`Download ${pluginNote(skill.plugin)}?`)) void changeSkill(skill.id, () => team.installSkill(skill.id, readCommit(skill.id)));
});
byId("skill-save").addEventListener("click", () => void saveSkillText(skillEdit.value));
byId("skill-pair-add").addEventListener("click", () => {
  const row = pairRow({ key: "", value: "" });
  byId("skill-pair-rows").append(row);
  row.querySelector("input")!.focus();
});
byId("skill-reset").addEventListener("click", () => {
  if (confirm("Replace your version with the downloaded one?")) void saveSkillText("");
});
skillDialog.addEventListener("close", () => {
  openSkill = "";
  edited_ = { id: "", saved: "" };
  listed_ = { id: "", saved: "" };
});
for (const head of document.querySelectorAll<HTMLButtonElement>("#skill-table th button")) {
  head.addEventListener("click", () => {
    const by = head.dataset.sort as SkillSort;
    skillSort = { by, down: skillSort.by === by && !skillSort.down };
    redrawSkills();
  });
}
byId("skill-apply").addEventListener("submit", (event) => {
  event.preventDefault();
  const id = openSkill;
  const roles = [...document.querySelectorAll<HTMLInputElement>("#skill-roles input:checked")].map((box) => box.value);
  const ai = byId<HTMLSelectElement>("skill-ai").value;
  const skill = catalog?.skills.find((s) => s.id === id);
  const text = textDirty() ? skillEdit.value : undefined;
  const list = listDirty() ? pairsShown() : undefined;
  const changed = text !== undefined || list !== undefined;
  byId("skill-saved").textContent = "";
  if (!roles.length && !changed) return void (byId("skill-apply-error").textContent = "Tick a role, or change the text or the list.");
  const who = roles.length ? `Give ${skill?.name ?? id} to ${roles.join(", ")}${ai === "any" ? "" : ` on ${ai}`}` : "Save your changes";
  // Roles that have it already get the new words too.
  const touched = [...new Set([...roles, ...(changed ? (skill?.applied.map((a) => a.role) ?? []) : [])])];
  const ends = touched.length ? ` The sessions of ${touched.join(", ")} end, so their next call starts new.` : "";
  const runs = roles.length ? " Its text becomes instructions for them, and they run with full permissions." : "";
  if (!confirm(`${who}?${runs}${ends}`)) return;
  const before = { text: edited_, list: listed_ };
  // Not dirty while saving, so what is saved is read again.
  edited_ = { id: "", saved: "" };
  listed_ = { id: "", saved: "" };
  void changeSkill(id, async () => {
    let textSaved = text === undefined;
    let listSaved = list === undefined;
    try {
      if (text !== undefined) await team.editSkill(id, text);
      textSaved = true;
      if (list !== undefined) await team.replaceInSkill(id, list);
      listSaved = true;
      for (const role of roles) await team.applySkill(id, role, ai, true);
      byId("skill-saved").textContent = roles.length ? "Applied." : "Saved.";
    } catch (error) {
      // What was not saved stays in the window.
      if (!textSaved) edited_ = before.text;
      if (!listSaved) listed_ = before.list;
      throw error;
    }
  });
});
