// The Documents page: every markdown file of the open project as a tree, and the one you pick.
// A plain script after team.js, whose helpers it uses.

let docFiles: DocFile[] = [];
let docShown = "";
let docProject = "";

/** Reads the list again and draws the tree; the document shown is read again too. */
async function loadDocs(): Promise<void> {
  await request(async () => {
    docFiles = await team.docs();
    drawDocTree();
    const next = docFiles.find((d) => d.path === docShown) ?? docFiles.find((d) => d.path === "README.md") ?? docFiles[0];
    // On a phone the list and the document take turns: the list comes first.
    const reading = byId("docs-body").classList.contains("reading");
    if (next) await showDoc(next.path);
    else byId("docs-page").replaceChildren(element("p", "small", "This project has no markdown files yet."));
    showDocList(!!next && !reading);
  });
}

/** Only on a narrow page, where one of the two is seen: the list, or the document. */
function showDocList(list: boolean): void {
  byId("docs-body").classList.toggle("reading", !list);
  byId("docs-list").hidden = list;
}

function openDocs(): void {
  const project = teamView?.open?.project ?? "";
  if (project !== docProject) docShown = "";
  showDocList(true);
  docProject = project;
  showView("docs");
  void loadDocs();
}

/** A folder per level, its files by title; a folder's README comes first. */
function drawDocTree(): void {
  const wanted = byId<HTMLInputElement>("docs-search").value.trim().toLowerCase();
  const tree = byId("docs-tree");
  const folders = new Map<string, HTMLElement>([["", tree]]);
  const folder = (path: string): HTMLElement => {
    const have = folders.get(path);
    if (have) return have;
    const cut = path.lastIndexOf("/");
    const box = document.createElement("details");
    box.open = true;
    box.append(element("summary", "", `${path.slice(cut + 1)}/`));
    folder(path.slice(0, Math.max(0, cut))).append(box);
    folders.set(path, box);
    return box;
  };
  tree.replaceChildren();
  const readme = (path: string) => (/(^|\/)readme\.md$/i.test(path) ? 0 : 1);
  const found = docFiles.filter((d) => `${d.title} ${d.summary} ${d.path} ${d.feature} ${d.code.join(" ")}`.toLowerCase().includes(wanted));
  const within = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
  for (const doc of found.sort((a, b) => within(a.path).localeCompare(within(b.path)) || readme(a.path) - readme(b.path) || a.path.localeCompare(b.path))) {
    const pick = button(doc.title, () => void request(() => showDoc(doc.path)));
    pick.title = [doc.path, doc.summary, doc.feature && `feature: ${doc.feature}`].filter(Boolean).join("\n");
    pick.dataset.path = doc.path;
    pick.setAttribute("aria-current", String(doc.path === docShown));
    if (!doc.templated) pick.append(element("span", "badge", " no template"));
    folder(within(doc.path)).append(pick);
  }
}

/** The path a link of a document points to, inside the project. */
function linkedDoc(from: string, target: string): string {
  const parts = target.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const part of target.split("#")[0].split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

async function showDoc(path: string): Promise<void> {
  const text = await team.readDoc(path);
  const doc = docFiles.find((d) => d.path === path);
  docShown = path;
  const head = element("div", "doc-head");
  const checked = doc?.verified && `checked at ${doc.verified}`;
  head.append(element("div", "small", [path, doc?.owner, doc?.feature, doc?.updated, checked].filter(Boolean).join(" · ")));
  if (doc?.summary) head.append(element("div", "doc-summary", doc.summary));
  // The same feature in the other roles' folders, and the code the document describes.
  const others = docFiles.filter((d) => doc?.feature && d.feature === doc.feature && d.path !== path);
  if (others.length) {
    const row = element("div", "small", "Same feature: ");
    for (const other of others) row.append(button(other.owner ? `${other.owner}: ${other.title}` : other.title, () => void request(() => showDoc(other.path))), " ");
    head.append(row);
  }
  if (doc?.code.length) head.append(element("div", "small", `Code: ${doc.code.join(", ")}`));
  // The template block is shown above, not as text.
  const body = renderMarkdown(text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, ""));
  // A link to another document of the project opens it here.
  for (const link of body.querySelectorAll<HTMLElement>("span[title]")) {
    const target = linkedDoc(path, link.title);
    if (!docFiles.some((d) => d.path === target)) continue;
    const open = button(link.textContent ?? target, () => void request(() => showDoc(target)));
    open.className = "doc-link";
    link.replaceWith(open);
  }
  byId("docs-page").replaceChildren(head, body);
  showDocList(false);
  byId("docs-page").scrollTop = 0;
  for (const pick of byId("docs-tree").querySelectorAll<HTMLElement>("button")) pick.setAttribute("aria-current", String(pick.dataset.path === path));
}

byId("docs-back").addEventListener("click", () => showView("team"));
byId("docs-list").addEventListener("click", () => showDocList(true));
byId("docs-reload").addEventListener("click", () => void loadDocs());
byId("docs-search").addEventListener("input", () => {
  showDocList(true);
  drawDocTree();
});
