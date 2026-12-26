// The tutorial's rules (Issue #37): its content, which steps and cards are available, where the
// step box goes, the keys, and what a tour may do to the app. No page is needed for any of them.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ENDED, GAP, MARGIN, type Rect, SHOWS, TOURS, type TourStep, availableSteps, cardState, nextIndex, nextLabel, placeBox, runTour, stepCount } from "../src/renderer/tutorial-core";

const tour = (id: string) => TOURS.find((t) => t.id === id)!;
const all = (): boolean => true;
const without = (...gone: string[]) => (at: string): boolean => !gone.includes(at);

// The wireframe the owner confirmed: every card and step is written there as it is here.
const demo = readFileSync(join(__dirname, "../docs/business/ui-system/tutorial.html"), "utf8");

describe("tutorial content", () => {
  it("TC-01 TC-02 every card and step has the id, control, title and text of the confirmed demo, in its order", () => {
    let from = 0;
    const next = (text: string): void => {
      const found = demo.indexOf(JSON.stringify(text), from);
      expect(found, `${text} is in the demo, after what comes before it`).toBeGreaterThan(-1);
      from = found;
    };
    for (const t of TOURS) {
      next(t.id);
      next(t.title);
      next(t.about);
      for (const step of t.steps) {
        from = demo.indexOf(`{ at: ${JSON.stringify(step.at)}`, from);
        expect(from, `${t.id}: a step at ${step.at}`).toBeGreaterThan(-1);
        next(step.title);
        next(step.text);
      }
    }
    // The demo has no card or step that is missing here.
    expect(demo.match(/\{ at: "/g)).toHaveLength(24);
    expect(demo.match(/\{ id: "/g)).toHaveLength(7);
    expect(demo).toContain("Needs a feature: create one first.");
  });

  it("TC-01 the card list is the seven tasks of the demo, in order", () => {
    expect(TOURS.map((t) => t.id)).toEqual(["sign-in", "project", "talk", "command", "cost", "agents", "documents"]);
    expect(TOURS.map((t) => t.title)).toEqual([
      "Sign in to your AIs",
      "Create a project and a feature",
      "Talk to the team",
      "Run a command",
      "See what it costs",
      "Keep working when an AI reaches its limit",
      "Find what the team knows",
    ]);
    for (const t of TOURS) expect(t.about.length).toBeGreaterThan(0);
  });

  it("TC-02 the content table has 24 steps, 3/4/4/3/3/4/3, each with a control, a title and a text", () => {
    expect(TOURS.map((t) => t.steps.length)).toEqual([3, 4, 4, 3, 3, 4, 3]);
    const steps = TOURS.flatMap((t) => t.steps);
    expect(steps).toHaveLength(24);
    for (const step of steps) {
      expect(step.at).toMatch(/^[a-z-]+$/);
      expect(step.title.length).toBeGreaterThan(0);
      expect(step.text.length).toBeGreaterThan(0);
    }
    expect(tour("talk").steps.map((s) => s.at)).toEqual(["composer", "composer", "reply-in-thread", "role-row"]);
    expect(steps.filter((s) => s.try).map((s) => s.title)).toEqual(["Name who must answer", "Type /"]);
    // Only the first two cards make sense without a feature.
    expect(TOURS.filter((t) => !t.needsFeature).map((t) => t.id)).toEqual(["sign-in", "project"]);
  });

  it("TC-23 a step may only show something: every show name is one of the allowed ones", () => {
    for (const step of TOURS.flatMap((t) => t.steps)) for (const name of step.show) expect(SHOWS).toContain(name);
    expect([...SHOWS].sort()).toEqual(["agents", "chat", "clis", "commands", "docs", "project-form", "projects", "roles", "thread"]);
  });
});

describe("available steps and cards", () => {
  it("TC-03 the project tour has 2 steps with no project, 3 with a project and no feature, 4 with a feature", () => {
    expect(availableSteps(tour("project"), without("new-feature", "feature-row"))).toHaveLength(2);
    expect(availableSteps(tour("project"), without("feature-row"))).toHaveLength(3);
    expect(availableSteps(tour("project"), all)).toHaveLength(4);
  });

  it("TC-27 a step whose control is absent is left out, and a tour with none is not ready", () => {
    const left = availableSteps(tour("command"), without("command-steps"));
    expect(left.map((s) => s.at)).toEqual(["composer", "tab-commands"]);
    expect(stepCount(1, left.length)).toBe("Step 2 of 2");
    expect(availableSteps(tour("cost"), () => false)).toEqual([]);
    expect(cardState(tour("cost"), { hasFeature: true, featureOpen: true }, 0)).toEqual({ ready: false, note: "Nothing to show right now." });
  });

  it("TC-49 the agents tour has its gray step only when a role is gray", () => {
    const steps = availableSteps(tour("agents"), all);
    expect(steps).toHaveLength(4);
    expect(steps[3].at).toBe("role-gray");
    expect(availableSteps(tour("agents"), without("role-gray"))).toHaveLength(3);
  });

  it("TC-04 with no feature chat open only the first two cards are ready, and the others say why", () => {
    const none = { hasFeature: false, featureOpen: false };
    const closed = { hasFeature: true, featureOpen: false };
    for (const t of TOURS) {
      const count = t.steps.length;
      if (!t.needsFeature) {
        expect(cardState(t, none, count)).toEqual({ ready: true, note: `${count} steps` });
        continue;
      }
      expect(cardState(t, none, count)).toEqual({ ready: false, note: "Needs a feature: create one first." });
      expect(cardState(t, closed, count)).toEqual({ ready: false, note: "Open a feature first." });
      expect(cardState(t, { hasFeature: true, featureOpen: true }, count).ready).toBe(true);
    }
    expect(cardState(tour("project"), none, 1).note).toBe("1 step");
  });

  it("TC-14 the step box says which step it is, and Done on the last", () => {
    expect(stepCount(1, 4)).toBe("Step 2 of 4");
    expect(nextLabel(1, 4)).toBe("Next");
    expect(nextLabel(3, 4)).toBe("Done");
  });
});

describe("keys and buttons", () => {
  it("TC-07 Next and → end the tour on the last step, Back and ← stay on the first, a middle step moves by one", () => {
    for (const key of ["Next", "ArrowRight"]) {
      expect(nextIndex(3, 4, key)).toBe(ENDED);
      expect(nextIndex(1, 4, key)).toBe(2);
    }
    for (const key of ["Back", "ArrowLeft"]) {
      expect(nextIndex(0, 4, key)).toBe(0);
      expect(nextIndex(2, 4, key)).toBe(1);
    }
    expect(nextIndex(2, 4, "End")).toBe(ENDED);
  });

  it("TC-08 arrows do nothing while the owner types, and Escape ends the tour anywhere", () => {
    expect(nextIndex(1, 4, "ArrowRight", true)).toBe(1);
    expect(nextIndex(1, 4, "ArrowLeft", true)).toBe(1);
    expect(nextIndex(1, 4, "Escape", true)).toBe(ENDED);
    expect(nextIndex(1, 4, "Escape")).toBe(ENDED);
    expect(nextIndex(1, 4, "a")).toBe(1);
  });
});

describe("the step box", () => {
  const BOX = { width: 320, height: 170 };
  const overlaps = (a: Rect, at: { x: number; y: number }): boolean =>
    !(at.x + BOX.width <= a.left || at.x >= a.right || at.y + BOX.height <= a.top || at.y >= a.bottom);

  it("TC-05 it goes below the control, above it near the bottom, and beside it with no room above or below", () => {
    const win = { width: 900, height: 560 };
    expect(placeBox({ left: 100, top: 40, right: 200, bottom: 70 }, BOX, win)).toEqual({ x: 100, y: 70 + GAP });
    expect(placeBox({ left: 100, top: 500, right: 200, bottom: 540 }, BOX, win)).toEqual({ x: 100, y: 500 - GAP - BOX.height });
    // Near the right edge it is kept inside the window.
    expect(placeBox({ left: 800, top: 40, right: 890, bottom: 70 }, BOX, win).x).toBe(900 - BOX.width - MARGIN);
    // A list as tall as the window: right of it, else left.
    expect(placeBox({ left: 0, top: 0, right: 250, bottom: 560 }, BOX, win)).toEqual({ x: 250 + GAP, y: MARGIN });
    expect(placeBox({ left: 650, top: 0, right: 900, bottom: 560 }, BOX, win)).toEqual({ x: 650 - GAP - BOX.width, y: MARGIN });
  });

  it("TC-06 at 900×560, 1360×840 and 2560×1440 it is inside the window with its margin and clear of the control", () => {
    for (const win of [{ width: 900, height: 560 }, { width: 1360, height: 840 }, { width: 2560, height: 1440 }]) {
      const { width: w, height: h } = win;
      // Where the tutorial's controls are: the left panel and its footer, the message box with its
      // open list, the bars above it, the right panel's rows and forms, the tabs, and two tall lists.
      const areas: Rect[] = [
        { left: 160, top: 8, right: 225, bottom: 44 },
        { left: 0, top: 50, right: 230, bottom: 230 },
        { left: 8, top: h - 50, right: 222, bottom: h - 8 },
        { left: 235, top: h - 90, right: w - 360, bottom: h },
        { left: 235, top: h - 240, right: w - 360, bottom: h },
        { left: 235, top: h - 150, right: w - 360, bottom: h - 95 },
        { left: 250, top: 120, right: 420, bottom: 150 },
        { left: w - 354, top: 50, right: w - 64, bottom: 90 },
        { left: w - 354, top: 200, right: w - 64, bottom: 420 },
        { left: w - 354, top: h - 110, right: w - 64, bottom: h },
        { left: w - 504, top: 80, right: w - 64, bottom: 110 },
        { left: 400, top: 6, right: 480, bottom: 40 },
        { left: 230, top: 44, right: 480, bottom: h },
        { left: 230, top: 44, right: 490, bottom: h },
      ];
      for (const area of areas) {
        const at = placeBox(area, BOX, win);
        expect(at.x).toBeGreaterThanOrEqual(MARGIN);
        expect(at.y).toBeGreaterThanOrEqual(MARGIN);
        expect(at.x + BOX.width).toBeLessThanOrEqual(w - MARGIN);
        expect(at.y + BOX.height).toBeLessThanOrEqual(h - MARGIN);
        expect(overlaps(area, at), `${JSON.stringify(area)} in ${w}×${h}`).toBe(false);
      }
    }
  });
});

describe("a tour run", () => {
  /** A tour whose every call to the app is written down. */
  function recorded(steps: TourStep[]) {
    const calls: string[] = [];
    const run = runTour(steps, {
      restore: () => void calls.push("restore"),
      show: (name) => void calls.push(`show:${name}`),
      draw: (step, index, count) => void calls.push(`draw:${step.at}:${index + 1}/${count}`),
      close: () => void calls.push("close"),
    });
    return { calls, run };
  }

  it("TC-23 a run only restores, shows, draws and closes, and every step starts from the app as it was", () => {
    for (const t of TOURS) {
      const { calls, run } = recorded(t.steps);
      t.steps.forEach(() => run.press("Next"));
      expect(run.index()).toBe(ENDED);
      for (const call of calls) expect(call).toMatch(/^(restore|close|draw:[a-z-]+:\d+\/\d+|show:(chat|clis|commands|docs|projects|project-form|roles|agents|thread))$/);
      // Each step: restore, its shows, its draw. Then the end: restore, close.
      const expected = [...t.steps.flatMap((step, i) => ["restore", ...step.show.map((name) => `show:${name}`), `draw:${step.at}:${i + 1}/${t.steps.length}`]), "restore", "close"];
      expect(calls).toEqual(expected);
    }
  });

  it("TC-23 ending at any step restores the app, and nothing happens after the end", () => {
    const { calls, run } = recorded(tour("agents").steps);
    run.press("Next");
    run.press("Escape");
    expect(calls.slice(-2)).toEqual(["restore", "close"]);
    const length = calls.length;
    run.press("Next");
    run.retake([]);
    expect(calls).toHaveLength(length);
  });

  it("TC-07 Back on the first step draws nothing again, and typing holds the arrows", () => {
    const { calls, run } = recorded(tour("talk").steps);
    const length = calls.length;
    run.press("Back");
    run.press("ArrowRight", true);
    expect(calls).toHaveLength(length);
    expect(run.index()).toBe(0);
  });

  it("TC-30 a control that goes away during its step moves the tour to the next step still there, or ends it", () => {
    const steps = tour("command").steps;
    const { calls, run } = recorded(steps);
    run.press("Next");
    expect(run.index()).toBe(1);
    // The steps bar closed: the tour shows the Commands tab as step 2 of 2.
    run.retake([steps[0], steps[2]]);
    expect(calls.at(-1)).toBe("draw:tab-commands:2/2");
    // The last control goes too: the tour ends.
    run.retake([steps[0]]);
    expect(calls.slice(-2)).toEqual(["restore", "close"]);
    expect(run.index()).toBe(ENDED);
  });

  it("TC-27 a tour with no step closes at once", () => {
    const { calls, run } = recorded([]);
    expect(calls).toEqual(["restore", "close"]);
    expect(run.index()).toBe(ENDED);
  });
});
