// The Tutorial page and its tours, drawn over the real window. A module after team.js, whose
// helpers it uses; the rules and the content are in tutorial-core.ts. A tour only points: it has
// no way to send, create, save or delete. Checked by `pnpm smoke:team`.
import { type Rect, type Show, type Tour, type TourRun, type TourStep, ENDED, TOURS, availableSteps, cardState, nextLabel, placeBox, runTour, stepCount } from "./tutorial-core.js";

const tourBox = byId("tour-box");
const tourRing = byId("tour-ring");
const tourNext = byId<HTMLButtonElement>("tour-next");
const tourBack = byId<HTMLButtonElement>("tour-back");
const commandList = byId("command-list");
/** The room between a control and its ring. */
const RING = 5;

/** The control a step points at, looked up by name each time: lists are drawn again often. */
const control = (at: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-tutorial-target="${at}"]`);

/** A control is there when it is in the page and not put away; the project form is shown by its step. */
const present = (at: string): boolean => {
  const node = control(at);
  return !!node && (!node.hidden || at === "project-form");
};

// The tour that is running, the step it shows, and the app as it was before it.
let run: TourRun | undefined;
let tour: Tour | undefined;
let shown: TourStep | undefined;
let before: { page: "team" | "tutorial"; form: boolean; editing: string; right: "roles" | "thread" | undefined; projects: boolean; stored: (string | null)[]; draft: string } | undefined;
// What this file made inert, so only that is undone.
let held: HTMLElement[] = [];
let drawn = "";

const STORED = ["panel-projects", "panel-roles"];

/** Which right panel is open, from its button. */
const rightPanel = (): "roles" | "thread" | undefined =>
  (["roles", "thread"] as const).find((name) => byId(`menu-${name}`).getAttribute("aria-expanded") === "true");

function release(): void {
  for (const node of held) node.inert = false;
  held = [];
}

function hold(nodes: (Element | null)[]): void {
  for (const node of nodes) {
    if (!(node instanceof HTMLElement) || node.inert) continue;
    node.inert = true;
    held.push(node);
  }
}

/**
 * Nothing in the window reacts during a tour but the step box. In a "Try it" step the message box
 * and its list stay usable, so everything around them is held instead of the whole view.
 */
function holdWindow(step: TourStep): void {
  if (!step.try) return hold([byId("view-team"), byId("show-projects"), byId("show-right")]);
  const chat = byId("page-chat");
  hold([
    ...["panel-projects", "panel-roles", "panel-thread", "right-menu", "show-projects", "show-right"].map((id) => byId(id)),
    ...[...byId("center").children].filter((node) => node !== chat),
    ...[...chat.children].filter((node) => node.id !== "composer" && node !== commandList),
    ...byId("composer").querySelectorAll("button"),
  ]);
}

/** Puts back everything a step showed. The draft comes back when the tour closes. */
function restore(): void {
  if (!before) return;
  release();
  showView(before.page);
  projectForm.hidden = before.form;
  if (editing !== before.editing) edit(before.editing);
  setProjects(before.projects);
  setRight(before.right);
  // Showing a panel writes what the window remembers: that goes back too.
  STORED.forEach((name, i) => (before!.stored[i] === null ? localStorage.removeItem(name) : localStorage.setItem(name, before!.stored[i]!)));
  message.value = "";
  drawSuggestions();
}

/** The only things a tour does to the app, each undone by `restore`. */
function show(name: Show): void {
  if (name === "chat") showView("team");
  else if (name === "clis" || name === "commands") showView(name);
  else if (name === "docs") openDocs();
  else if (name === "projects") setProjects(true);
  else if (name === "project-form") projectForm.hidden = false;
  else if (name === "roles") setRight("roles");
  else if (name === "thread") setRight("thread");
  else if (name === "agents") {
    const first = teamView ? rolesInOrder(teamView)[0] : undefined;
    if (first) edit(first.name);
  }
}

function draw(step: TourStep, index: number, count: number): void {
  shown = step;
  byId("tour-title").textContent = step.title;
  byId("tour-text").textContent = step.text;
  byId("tour-count").textContent = stepCount(index, count);
  tourBack.disabled = index === 0;
  tourNext.textContent = nextLabel(index, count);
  tourRing.classList.toggle("open", !!step.try);
  // Which control the ring is on, for the checks of the screen.
  tourRing.dataset.at = step.at;
  byId("tour").hidden = false;
  document.body.classList.add("touring");
  holdWindow(step);
  control(step.at)?.scrollIntoView({ block: "nearest" });
  drawn = "";
  place();
  tourNext.focus();
}

function close(): void {
  const draft = before?.draft ?? "";
  run = tour = shown = before = undefined;
  byId("tour").hidden = true;
  document.body.classList.remove("touring");
  message.value = draft;
  drawSuggestions();
  drawCards();
  // Focus returns to where the tutorial is opened from, or to what brings that panel back.
  (byId("panel-projects").inert ? byId("show-projects") : byId("tab-tutorial")).focus();
}

/** The ringed area: the control, and in a "Try it" step its open suggestion list with it. */
function ringed(step: TourStep): Rect | undefined {
  const node = control(step.at);
  if (!node || (node.hidden && step.at !== "project-form")) return undefined;
  const own = node.getBoundingClientRect();
  const more = step.try && !commandList.hidden ? commandList.getBoundingClientRect() : own;
  return {
    left: Math.max(0, Math.min(own.left, more.left) - RING),
    top: Math.max(0, Math.min(own.top, more.top) - RING),
    right: Math.min(innerWidth, Math.max(own.right, more.right) + RING),
    bottom: Math.min(innerHeight, Math.max(own.bottom, more.bottom) + RING),
  };
}

/** Puts the dim, the ring and the box where the control is now. */
function place(): void {
  if (!run || !shown || !tour) return;
  const area = ringed(shown);
  // The control went away during its step: the tour goes on with what is still there.
  if (!area) return run.retake(availableSteps(tour, present));
  const key = JSON.stringify([area, innerWidth, innerHeight, tourBox.offsetHeight]);
  if (key === drawn) return;
  drawn = key;
  const px = (n: number): string => `${Math.round(n)}px`;
  const [top, bottom, left, right] = [...document.querySelectorAll<HTMLElement>(".tour-dim")];
  const set = (node: HTMLElement, x: number, y: number, width: number, height: number): void => {
    Object.assign(node.style, { left: px(x), top: px(y), width: px(Math.max(0, width)), height: px(Math.max(0, height)) });
  };
  set(top, 0, 0, innerWidth, area.top);
  set(bottom, 0, area.bottom, innerWidth, innerHeight - area.bottom);
  set(left, 0, area.top, area.left, area.bottom - area.top);
  set(right, area.right, area.top, innerWidth - area.right, area.bottom - area.top);
  set(tourRing, area.left, area.top, area.right - area.left, area.bottom - area.top);
  const at = placeBox(area, { width: tourBox.offsetWidth, height: tourBox.offsetHeight }, { width: innerWidth, height: innerHeight });
  tourBox.style.left = px(at.x);
  tourBox.style.top = px(at.y);
}

// A redraw, a scroll, a resize or a sliding panel moves the control: the ring follows on the next frame.
function follow(): void {
  if (!run) return;
  place();
  requestAnimationFrame(follow);
}

/** Starts a card's tour with the steps whose control is there now. */
function start(id: string): void {
  const picked = TOURS.find((t) => t.id === id);
  if (run || !picked) return;
  const steps = availableSteps(picked, present);
  if (!steps.length) return;
  tour = picked;
  before = {
    page: byId("page-tutorial").hidden ? "team" : "tutorial",
    form: !!projectForm.hidden,
    editing,
    right: rightPanel(),
    projects: !byId("panel-projects").inert,
    stored: STORED.map((name) => localStorage.getItem(name)),
    draft: message.value,
  };
  run = runTour(steps, { restore, show, draw, close });
  requestAnimationFrame(follow);
}

function press(key: string): void {
  const typing = /^(TEXTAREA|INPUT|SELECT)$/.test(document.activeElement?.tagName ?? "");
  run?.press(key, typing);
  if (run?.index() === ENDED) run = undefined;
}

tourNext.addEventListener("click", () => press("Next"));
tourBack.addEventListener("click", () => press("Back"));
byId("tour-end").addEventListener("click", () => press("End"));
document.addEventListener(
  "keydown",
  (event) => {
    if (!run || !["Escape", "ArrowRight", "ArrowLeft"].includes(event.key)) return;
    const typing = document.activeElement === message;
    if (event.key === "Escape" && !commandList.hidden) {
      // Escape closes an open list first: the message box does it itself while it has the focus.
      if (!typing) {
        message.value = "";
        drawSuggestions();
      }
      return;
    }
    if (event.key !== "Escape" && typing) return;
    event.preventDefault();
    press(event.key);
  },
  true,
);

/** The cards: one per task, with why a tour cannot start when it cannot. */
function drawCards(): void {
  if (byId("page-tutorial").hidden) return;
  const app = {
    hasFeature: !!teamView?.projects.some((project) => project.sessions.length > 0),
    featureOpen: !!teamView?.open && teamView.open.session !== PROJECT_CHAT,
  };
  const focused = (document.activeElement as HTMLElement | null)?.dataset.start;
  byId("tutorial-cards").replaceChildren(
    ...TOURS.map((card) => {
      const state = cardState(card, app, availableSteps(card, present).length);
      const node = element("div", "tutorial-card");
      node.dataset.testid = `tutorial-card-${card.id}`;
      const title = element("h2", "", card.title);
      const go = button("Show me", () => start(card.id));
      go.dataset.start = card.id;
      go.dataset.testid = `tutorial-start-${card.id}`;
      go.disabled = !state.ready;
      const foot = element("div", "line");
      foot.append(go, element("span", "small", state.note));
      node.append(title, element("p", "small", card.about), foot);
      return node;
    }),
  );
  if (focused) document.querySelector<HTMLElement>(`[data-start="${focused}"]`)?.focus();
}

tutorialHooks.start = start;
tutorialHooks.redraw = drawCards;
tutorialHooks.running = () => !!run;
