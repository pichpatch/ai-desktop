// The Skill index: the official skills in a table you can search and sort, to install, read and
// give to roles. A plain script after settings.js, whose helpers it uses. Everything read from a
// repository is shown as text.

// Every function here is checked by `pnpm smoke:team`.

type SkillSort = "name" | "madeFor" | "source" | "installed" | "applied";

const skillRows = byId("skill-rows");
const skillDialog = byId<HTMLDialogElement>("skill-detail");
/** The element the page scrolls in. */
const skillScroll = document.querySelector<HTMLElement>("#view-settings main")!;
/** How many rows are drawn at first, and added each time you reach the end. */
const SKILL_STEP = 25;
let skillShown = SKILL_STEP;
let catalog: CatalogView | undefined;
let skillSort: { by: SkillSort; down: boolean } = { by: "name", down: false };
/** The skill that is open above the table. */
let openSkill = "";
/** The commit of the text shown for it. */
let openCommit = "";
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

/** The rows that match the search, in the chosen order. */
function drawSkills(): void {
  if (!catalog) return;
  const words = byId<HTMLInputElement>("skill-search").value.trim().toLowerCase();
  const { by, down } = skillSort;
  const key = (s: CatalogSkill): string => (by === "installed" ? (s.installed ? "0" : "1") : by === "applied" ? appliedText(s) || "~" : s[by]);
  const made = byId<HTMLSelectElement>("skill-made").value;
  const found = catalog.skills
    .filter((s) => !made || s.madeFor === made)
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
          if (confirm(`Uninstall ${skill.name}? Its downloaded files are removed.${used}`)) void changeSkill(skill.id, () => team.uninstallSkill(skill.id));
        } else {
          // Once it is there, choose who gets it.
          void changeSkill(skill.id, () => team.installSkill(skill.id)).then(() => {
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
          item.append(element("span", "", a.ai === "any" ? a.role : `${a.role} · ${a.ai}`));
          item.append(button("×", () => void changeSkill(skill.id, () => team.applySkill(skill.id, a.role, a.ai, false))));
          return item;
        })
      : [element("li", "small", "Install it to give it to a role.")]),
  );
}

/** Opens a skill over the table: its whole text, its files and who gets it. */
async function showSkill(id: string): Promise<void> {
  openSkill = id;
  const skill = catalog?.skills.find((s) => s.id === id);
  if (!skill) return;
  if (!skillDialog.open) {
    byId("skill-apply-error").textContent = "";
    for (const box of document.querySelectorAll<HTMLInputElement>("#skill-roles input")) box.checked = false;
    skillDialog.showModal();
  }
  byId("skill-title").textContent = skill.name;
  byId("skill-text").textContent = "Reading…";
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
    byId("skill-text").textContent = preview.text;
    openCommit = preview.commit;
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
skillScroll.addEventListener("scroll", () => {
  if (byId("settings-index").hidden || skillShown >= (catalog?.skills.length ?? 0)) return;
  if (skillScroll.scrollTop + skillScroll.clientHeight < skillScroll.scrollHeight - 300) return;
  skillShown += SKILL_STEP;
  drawSkills();
});
byId("skill-refresh").addEventListener("click", () => void openCatalog(true));
byId("skill-close").addEventListener("click", () => skillDialog.close());
skillDialog.addEventListener("close", () => (openSkill = ""));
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
  const name = catalog?.skills.find((s) => s.id === id)?.name ?? id;
  if (!roles.length) return void (byId("skill-apply-error").textContent = "Tick at least one role.");
  if (!confirm(`Give ${name} to ${roles.join(", ")}${ai === "any" ? "" : ` on ${ai}`}? Its text becomes instructions for them, and they run with full permissions. Their sessions end, so their next call starts new.`)) return;
  void changeSkill(id, async () => {
    for (const role of roles) await team.applySkill(id, role, ai, true);
  });
});
