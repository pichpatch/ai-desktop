import { describe, expect, it } from "vitest";
import { findCli, parseAgy, parseClaude, parseCodex, parseOpencode } from "../src/main/clis";
import { childEnv, extractPath, findBinary, mergePath } from "../src/main/env";

describe("login status", () => {
  it("reads claude without keeping personal fields", () => {
    const out = '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max","email":"a@b.test"}';
    expect(parseClaude(out)).toEqual({ state: "logged-in", detail: "claude.ai · max" });
    expect(parseClaude('{"loggedIn":false}').state).toBe("logged-out");
    expect(parseClaude("boom").state).toBe("unknown");
  });

  it("reads codex", () => {
    expect(parseCodex("Logged in using ChatGPT\n")).toEqual({ state: "logged-in", detail: "ChatGPT" });
    expect(parseCodex("Not logged in\n").state).toBe("logged-out");
    expect(parseCodex("").state).toBe("unknown");
  });

  it("reads opencode's coloured list", () => {
    const out = "┌  Credentials \u001b[90m~/x/auth.json\n│\n●  OpenCode Go \u001b[90mapi\n│\n●  OpenAI \u001b[90moauth\n│\n└  2 credentials\n";
    expect(parseOpencode(out, 0)).toEqual({ state: "logged-in", detail: "OpenCode Go, OpenAI" });
    expect(parseOpencode("└  0 credentials\n", 0).state).toBe("logged-out");
    expect(parseOpencode(out, 1).state).toBe("unknown");
  });

  it("reads agy usage and never guesses logged out", () => {
    const out = '{"status":"SUCCESS","command":{"data":{"groups":[{"buckets":[{"remaining_fraction":0.934,"window":"weekly"}]}]}}}';
    expect(parseAgy(out)).toEqual({ state: "logged-in", detail: "93% weekly left" });
    expect(parseAgy('{"status":"ERROR"}').state).toBe("unknown");
  });

  it("refuses names outside the fixed list", () => {
    expect(() => findCli("sh")).toThrow();
  });
});

describe("environment", () => {
  it("takes the PATH from between the marks, ignoring shell noise", () => {
    expect(extractPath("hello from zshrc\n__AI_DESKTOP__/a:/b__AI_DESKTOP__")).toBe("/a:/b");
    expect(extractPath("broken")).toBe("");
  });

  it("merges without duplicates or relative folders", () => {
    expect(mergePath("/a:/b", "/b:.:bin:/c")).toBe("/a:/b:/c");
  });

  it("finds only executables", () => {
    expect(findBinary("sh", "/nowhere:/bin")).toBe("/bin/sh");
    expect(findBinary("hosts", "/etc")).toBeUndefined();
  });

  it("removes API keys and parent-session variables from child processes", () => {
    const env = childEnv(
      { HOME: "/h", ANTHROPIC_API_KEY: "x", OPENAI_API_KEY: "x", CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli" },
      "/bin",
    );
    expect(Object.keys(env).sort()).toEqual(["HOME", "LANG", "PATH", "TERM"]);
  });
});
