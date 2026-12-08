import { describe, expect, it } from "vitest";
import { cleanModels, isApi, modelKey, opencodeOauth, Unavailable } from "../src/main/models";

describe("models", () => {
  it("AC-27 labels pay-as-you-go accounts", () => {
    const check = { state: "logged-in" as const, detail: "claude.ai · max", oauth: ["OpenAI"] };
    expect(isApi({ cli: "claude", model: "x", effort: "" }, check)).toBe(false);
    expect(isApi({ cli: "claude", model: "x", effort: "" }, { ...check, detail: "api_key" })).toBe(true);
    expect(isApi({ cli: "codex", model: "x", effort: "" }, { ...check, detail: "API key" })).toBe(true);
    expect(isApi({ cli: "codex", model: "x", effort: "" }, { ...check, detail: "ChatGPT" })).toBe(false);
    const open = (model: string) => isApi({ cli: "opencode", model, effort: "" }, check);
    expect(open("opencode-go/deepseek-v4.1-flash")).toBe(false);
    expect(open("opencode/deepseek-v4.1-flash-free")).toBe(false);
    expect(open("openai/gpt-6")).toBe(false);
    expect(open("anthropic/claude-opus-5-5")).toBe(true);
    expect(open("opencode/claude-opus-5-5")).toBe(true);
  });

  it("reads which opencode providers use a subscription login", () => {
    expect(opencodeOauth("●  OpenCode Go \u001b[90mapi\n●  OpenAI \u001b[90moauth\n")).toEqual(["OpenAI"]);
  });

  it("AC-05 keeps a model away until its time, or until cleared", () => {
    const away = new Unavailable();
    const key = modelKey({ cli: "codex", model: "m", effort: "low" });
    away.mark(key, 1000, 5000);
    expect(away.until(key, 4999)).toBe(5000);
    expect(away.until(key, 5000)).toBeUndefined();
    away.mark(key, 1000);
    expect(away.until(key, 1000 + 15 * 60_000 - 1)).toBeDefined();
    away.clear([key]);
    expect(away.until(key, 1000)).toBeUndefined();
  });

  it("refuses model entries that could pass as options", () => {
    const good = { cli: "claude", model: "claude-opus-5-5", effort: "" };
    expect(cleanModels([good])).toEqual([good]);
    for (const bad of [[{ ...good, model: "--help" }], [{ ...good, cli: "sh" }], [{ ...good, effort: "x y" }], [good, good], "x"]) {
      expect(() => cleanModels(bad)).toThrow();
    }
  });
});
