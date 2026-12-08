import { describe, expect, it } from "vitest";
import { buildPrompt, chat, git } from "../src/main/prompt";
import { temp } from "./helpers";

describe("prompt", () => {
  const message = { from: "owner", text: "x".repeat(40_000), at: "" };

  it("keeps the newest chat when it is long, without app notes", () => {
    const text = chat([message, { ...message, from: "dev", to: "pm", text: "y".repeat(40_000) }, { ...message, from: "app", text: "note" }]);
    expect(text.length).toBeLessThan(61_000);
    expect(text).toContain("older messages left out");
    expect(text.endsWith("yyy")).toBe(true);
    expect(text).not.toContain("note");
  });

  it("gives nothing for a folder without git", () => {
    expect(git(temp(), "status")).toBe("");
  });

  it("puts the request last", () => {
    const text = buildPrompt({ role: "dev", history: "[pm] hi", from: "pm", request: "do it" });
    expect(text).toBe("# New since your last turn\n\n[pm] hi\n\n# Request from pm\n\ndo it");
  });
});
