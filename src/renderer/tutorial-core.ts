// The tutorial's content and its rules, with no page, storage or bridge inside: tutorial.ts draws
// them and test/tutorial.test.ts checks them. Docs: docs/business/tutorial.md, docs/tech/tutorial.md.

/**
 * What a tour may do to bring a control on screen. Each one only shows something, and the shell
 * puts it back when the tour ends. There is no name here that sends, creates, saves or deletes.
 */
export const SHOWS = ["chat", "clis", "commands", "docs", "projects", "project-form", "roles", "agents", "thread"] as const;
export type Show = (typeof SHOWS)[number];

export interface TourStep {
  /** The control's `data-tutorial-target` name. */
  at: string;
  title: string;
  text: string;
  /** What must be shown first, in order. */
  show: Show[];
  /** A "Try it" step: the message box takes typing, and nothing is sent. */
  try?: boolean;
}

export interface Tour {
  id: string;
  title: string;
  about: string;
  /** The tour makes sense only inside a feature's chat. */
  needsFeature: boolean;
  steps: TourStep[];
}

/** One card per task, its steps in the order of the screen. A change a user can see changes this table in the same commit. */
export const TOURS: Tour[] = [
  {
    id: "sign-in",
    title: "Sign in to your AIs",
    about: "See which AI can work, and sign in to one that cannot.",
    needsFeature: false,
    steps: [
      { at: "settings", show: ["projects"], title: "Open Settings", text: "The AIs the team runs on are listed under Settings." },
      { at: "tab-clis", show: ["clis"], title: "CLIs", text: "Each AI shows logged in, logged out or not installed." },
      { at: "cli-list", show: ["clis"], title: "Sign in in its terminal", text: "A logged-out AI has a Sign in button: press it and sign in there. The app never reads or keeps your subscription token." },
    ],
  },
  {
    id: "project",
    title: "Create a project and a feature",
    about: "A project is a folder on this Mac. A feature is one piece of work with its own chat.",
    needsFeature: false,
    steps: [
      { at: "new-project", show: ["projects"], title: "New project", text: "Press New to add a project." },
      { at: "project-form", show: ["projects", "project-form"], title: "Name, brief and folder", text: "Give it a name, say in a few lines what it is, and choose its folder. Commands that open Issues or PRs need a GitHub repository." },
      { at: "new-feature", show: ["projects"], title: "Add a feature", text: "Press + beside the project. A new feature starts with dev, design, qa and cybersecurity." },
      { at: "feature-row", show: ["projects"], title: "Open, rename, fork or delete", text: "Click a feature to open its chat. Right-click it to rename, fork or delete it." },
    ],
  },
  {
    id: "talk",
    title: "Talk to the team",
    about: "Write to everyone, name the role that must answer, or talk to one role in private.",
    needsFeature: true,
    steps: [
      { at: "composer", show: ["chat"], title: "Write to everyone", text: "Without a name, design answers first unless the task is clearly another role's. The others react 👀." },
      { at: "composer", show: ["chat"], try: true, title: "Name who must answer", text: "Start the message with @ and a role. Try it: type @ in the box and pick one. Nothing is sent." },
      { at: "reply-in-thread", show: ["chat"], title: "Answers are in a thread", text: "The roles answer under your message. Reply in thread continues with the roles in it." },
      { at: "role-row", show: ["chat", "roles"], title: "Private chat with one role", text: "Click a role's name. Only that role reads the private chat. Show all roles brings you back." },
    ],
  },
  {
    id: "command",
    title: "Run a command",
    about: "Repeatable work, such as writing an Issue or building it, runs the roles in order.",
    needsFeature: true,
    steps: [
      { at: "composer", show: ["chat"], try: true, title: "Type /", text: "A list of commands appears. Try it: type / in the box. Only your own message starts a command." },
      { at: "command-steps", show: ["chat"], title: "It stops where you decide", text: "This bar shows the step and who is working. A command waits for you at a question, and nothing merges." },
      { at: "tab-commands", show: ["commands"], title: "Change or add your own", text: "Settings, then Commands: each command is a file you can read, edit, copy or add." },
    ],
  },
  {
    id: "cost",
    title: "See what it costs",
    about: "Tokens for each reply and each role, and how much of each AI is left.",
    needsFeature: true,
    steps: [
      { at: "reply-tokens", show: ["chat", "thread"], title: "Each reply", text: "R is tokens read, W is tokens written. Point at it for the exact numbers." },
      { at: "role-tokens", show: ["chat", "roles"], title: "Each role in this feature", text: "The same count, added up for the role in this feature." },
      { at: "usage", show: ["chat", "roles"], title: "Usage left", text: "What remains of each AI. Point at one for each window and when it resets." },
    ],
  },
  {
    id: "agents",
    title: "Keep working when an AI reaches its limit",
    about: "Give a role a primary agent and fallbacks; the next one picks up the same work.",
    needsFeature: true,
    steps: [
      { at: "agents", show: ["chat", "roles"], title: "Agents", text: "Press Agents on a role to see what it runs on." },
      { at: "models", show: ["chat", "roles", "agents"], title: "Primary, then fallbacks", text: "The first agent is used first. When it is not available, the next one continues from the files. Try again checks it now." },
      { at: "model-form", show: ["chat", "roles", "agents"], title: "Add or change an agent", text: "Choose the AI, the model and the effort, then Add. A role has up to three fallbacks." },
      { at: "role-gray", show: ["chat", "roles"], title: "Gray: needs fixing", text: "No agent of this role is available, so it waits for you. The other roles keep working." },
    ],
  },
  {
    id: "documents",
    title: "Find what the team knows",
    about: "Every document the roles keep about the project, with search.",
    needsFeature: true,
    steps: [
      { at: "documents", show: ["projects"], title: "Documents", text: "Opens every markdown document of the project." },
      { at: "docs-search", show: ["docs"], title: "Search", text: "Search by title, summary or path." },
      { at: "docs-tree", show: ["docs"], title: "One folder per role", text: "Each role writes only in its own folder. An open document links to the same feature in the others." },
    ],
  },
];

/** The steps whose control is there now; `present` answers for one control name. */
export function availableSteps(tour: Tour, present: (at: string) => boolean): TourStep[] {
  return tour.steps.filter((step) => present(step.at));
}

export interface CardState {
  ready: boolean;
  /** Beside the button: the number of steps, or why the tour cannot start. */
  note: string;
}

/**
 * Whether a card's tour can start. `hasFeature`: some project has a feature. `featureOpen`: a
 * feature's chat is the open one. `steps`: how many of the tour's steps are available now.
 */
export function cardState(tour: Tour, app: { hasFeature: boolean; featureOpen: boolean }, steps: number): CardState {
  if (tour.needsFeature && !app.hasFeature) return { ready: false, note: "Needs a feature: create one first." };
  if (tour.needsFeature && !app.featureOpen) return { ready: false, note: "Open a feature first." };
  if (!steps) return { ready: false, note: "Nothing to show right now." };
  return { ready: true, note: steps === 1 ? "1 step" : `${steps} steps` };
}

/** "Step 2 of 4". */
export const stepCount = (index: number, count: number): string => `Step ${index + 1} of ${count}`;

/** The forward button: Done on the last step. */
export const nextLabel = (index: number, count: number): string => (index === count - 1 ? "Done" : "Next");

/** What ends a tour. */
export const ENDED = -1;

/**
 * The step after a button or a key: Next and → go on and end the tour on the last step, Back and ←
 * go back and stay on the first, End and Escape end it. Arrows do nothing while the owner types.
 */
export function nextIndex(index: number, count: number, key: string, typing = false): number {
  if (key === "End" || key === "Escape") return ENDED;
  const arrow = key === "ArrowRight" || key === "ArrowLeft";
  if (arrow && typing) return index;
  if (key === "Next" || key === "ArrowRight") return index === count - 1 ? ENDED : index + 1;
  if (key === "Back" || key === "ArrowLeft") return Math.max(0, index - 1);
  return index;
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The room kept between the step box and the window's edge, and between the box and the ring. */
export const MARGIN = 8;
export const GAP = 12;

/**
 * Where the step box goes: below the ringed area, else above, else right, else left, always inside
 * the window. With no room on any side it is kept inside the window and may cover the area.
 */
export function placeBox(area: Rect, box: { width: number; height: number }, win: { width: number; height: number }): { x: number; y: number } {
  const clamp = (value: number, size: number, max: number): number => Math.max(MARGIN, Math.min(value, max - size - MARGIN));
  const x = clamp(area.left, box.width, win.width);
  const y = clamp(area.top, box.height, win.height);
  if (area.bottom + GAP + box.height <= win.height - MARGIN) return { x, y: area.bottom + GAP };
  if (area.top - GAP - box.height >= MARGIN) return { x, y: area.top - GAP - box.height };
  if (area.right + GAP + box.width <= win.width - MARGIN) return { x: area.right + GAP, y };
  if (area.left - GAP - box.width >= MARGIN) return { x: area.left - GAP - box.width, y };
  return { x, y: clamp(area.bottom + GAP, box.height, win.height) };
}

/** What the shell gives a tour: the only things it can do to the app. */
export interface TourActions {
  /** Puts the app back as it was before the tour. */
  restore(): void;
  /** Brings one thing on screen. */
  show(name: Show): void;
  /** Draws a step: the ring, the box and its words. */
  draw(step: TourStep, index: number, count: number): void;
  /** Takes the ring and the box away. */
  close(): void;
}

export interface TourRun {
  /** The step shown, or ENDED. */
  index(): number;
  /** A button or a key: "Next", "Back", "End", "ArrowRight", "ArrowLeft", "Escape". */
  press(key: string, typing?: boolean): void;
  /** The shown step's control is gone: the steps still available replace the list. */
  retake(steps: TourStep[]): void;
}

/**
 * Runs a tour over `steps`. Every step starts from the app as it was, shows what the step names and
 * draws it; the end restores the app. It is given no way to send, create, save or delete.
 */
export function runTour(steps: TourStep[], actions: TourActions): TourRun {
  let list = steps;
  let at = list.length ? 0 : ENDED;
  const draw = (): void => {
    actions.restore();
    if (at === ENDED) return actions.close();
    for (const name of list[at].show) actions.show(name);
    actions.draw(list[at], at, list.length);
  };
  draw();
  return {
    index: () => at,
    press(key, typing = false) {
      if (at === ENDED) return;
      const next = nextIndex(at, list.length, key, typing);
      if (next === at) return;
      at = next;
      draw();
    },
    retake(left) {
      if (at === ENDED) return;
      // The step that follows the one that went: the first later step still in the list.
      const later = list.slice(at + 1).find((step) => left.includes(step));
      list = left;
      at = later ? left.indexOf(later) : ENDED;
      draw();
    },
  };
}
