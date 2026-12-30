// One place somebody looks at the team from: the app's window, or one browser page. What is open
// belongs to it, so two of them never move each other.

export interface Viewer {
  /** The person's name, kept on what they write; "" in the app's own window. */
  readonly name: string;
  /** The project and feature it shows. */
  opened?: { project: string; session: string };
  /** The role whose private chat it shows; the open chat when there is none. */
  direct?: string;
  /** The folder it chose for a new project. */
  picked: string;
}

/** Test: test/team-viewers.test.ts */
export function newViewer(name = ""): Viewer {
  // The name is put in front of a message an agent reads, so it cannot look like anything else.
  return { name: name.replace(/[^\p{L}\p{M}\p{N}.'-]+/gu, " ").trim().slice(0, 60), picked: "" };
}
