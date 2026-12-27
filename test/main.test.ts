import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { findCli, parseAgy, parseClaude, parseCodex, parseOpencode, parseOpencode2 } from "../src/main/clis";
import { childEnv, extractPath, findBinary, knownDirs, mergePath, searchPath } from "../src/main/env";
import { launch } from "../src/main/process";
import { isOwnPage, webAddress } from "../src/main/page";

const WINDOWS = process.platform === "win32";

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
    expect(parseOpencode(out, 0)).toEqual({ state: "logged-in", detail: "OpenCode Go, OpenAI", subscriptions: ["openai"] });
    expect(parseOpencode("└  0 credentials\n", 0).state).toBe("logged-out");
    expect(parseOpencode(out, 1).state).toBe("unknown");
  });

  it("reads OpenCode 2's list without keeping account labels", () => {
    const provider = (id: string, name: string, method: string) => ({ id, name, connections: [{ type: "credential", id: "c", label: "a@b.test", method }] });
    const out = JSON.stringify([provider("opencode-go", "OpenCode Go", "key"), provider("openai", "OpenAI", "oauth"), { id: "x", name: "X", connections: [] }]);
    expect(parseOpencode2(out, 0)).toEqual({ state: "logged-in", detail: "OpenCode Go, OpenAI", subscriptions: ["openai"] });
    expect(parseOpencode2("[]", 0).state).toBe("logged-out");
    expect(parseOpencode2("boom", 0).state).toBe("unknown");
    expect(parseOpencode2(out, 1).state).toBe("unknown");
  });

  it("reads agy usage and never guesses logged out", () => {
    const out = '{"status":"SUCCESS","command":{"data":{"groups":[{"buckets":[{"remaining_fraction":0.934,"window":"weekly"}]}]}}}';
    expect(parseAgy(out).usage?.windows).toEqual([{ label: "weekly", leftPercent: 93 }]);
    expect(parseAgy(out.replace('"weekly"', '"five_hour"')).usage?.windows).toEqual([{ label: "5h", leftPercent: 93 }]);
    expect(parseAgy('{"status":"ERROR"}').state).toBe("unknown");
    expect(parseAgy('{"status":"SUCCESS"}').state).toBe("unknown");
  });

  it("reads what the real CLIs print with an empty config folder (2026-12-08)", () => {
    expect(parseClaude('{\n  "loggedIn": false,\n  "authMethod": "none"\n}').state).toBe("logged-out");
    expect(parseCodex("Not logged in\n").state).toBe("logged-out");
    const opencode = "\u001b[0m\n┌  Credentials \u001b[90m/x/auth.json\n\u001b[0m│\n\u001b[0m└  0 credentials\n";
    expect(parseOpencode(opencode, 0).state).toBe("logged-out");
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
    const list = (...dirs: string[]) => dirs.join(delimiter);
    expect(mergePath(list("/a", "/b"), list("/b", ".", "bin", "/c"))).toBe(list("/a", "/b", "/c"));
  });

  it.runIf(WINDOWS)("starts what an npm or pnpm command file names, never the file itself", () => {
    const dir = mkdtempSync(join(tmpdir(), "ai-desktop-shim-"));
    try {
      mkdirSync(join(dir, "pkg"));
      for (const file of ["pkg/a.exe", "pkg/b.js", "a", "b"]) writeFileSync(join(dir, file), "");
      writeFileSync(join(dir, "a.cmd"), '@ECHO off\r\n"%dp0%\\pkg\\a.exe"   %*\r\n');
      writeFileSync(join(dir, "b.cmd"), '@"%~dp0\\node.exe"  "%~dp0\\pkg\\b.js" %*\r\n');
      writeFileSync(join(dir, "c.cmd"), "@echo something else %*\r\n");
      const [a, b] = ["a", "b"].map((name) => findBinary(name, dir)!);
      expect([a, b, findBinary("c", dir)]).toEqual([join(dir, "pkg", "a.exe"), join(dir, "pkg", "b.js"), undefined]);
      expect(launch(a, ["x"], {})).toEqual({ file: a, args: ["x"] });
      expect(launch(b, ["x"], {})).toEqual({ file: expect.stringMatching(/node\.exe$/i), args: [b, "x"] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.runIf(WINDOWS)("finds what was installed after the app was started", async () => {
    const before = process.env.PATH;
    process.env.PATH = "C:\\only";
    try {
      const path = await searchPath(true);
      // From the saved PATH alone: this folder is in no list of the app.
      expect(path.toLowerCase().split(";")).toContain("c:\\windows\\system32");
      expect(path).toContain("C:\\only");
    } finally {
      process.env.PATH = before;
    }
  }, 15_000);

  it.runIf(WINDOWS)("keeps one PATH, however Windows spells it", () => {
    expect(childEnv({ Path: "C:\\old", openai_api_key: "x" }, "C:\\new")).toEqual({ PATH: "C:\\new", TERM: "xterm-256color", LANG: "en_US.UTF-8" });
  });

  it.skipIf(WINDOWS)("finds only executables", () => {
    expect(findBinary("sh", "/nowhere:/bin")).toBe("/bin/sh");
    expect(findBinary("hosts", "/etc")).toBeUndefined();
  });

  it("looks in the usual install folders", () => {
    expect(knownDirs().some((dir) => dir.endsWith(WINDOWS ? "\\.local\\bin" : "/.claude/local"))).toBe(true);
  });

  it("accepts only our own page, however its address is encoded", () => {
    const page = join(tmpdir(), "a b", "ก", "index.html");
    expect(isOwnPage(pathToFileURL(page).href, page)).toBe(true);
    expect(isOwnPage(pathToFileURL(join(tmpdir(), "other.html")).href, page)).toBe(false);
    expect(isOwnPage("https://example.test/index.html", "/index.html")).toBe(false);
    expect(isOwnPage(undefined, "/index.html")).toBe(false);
  });

  it("removes API keys and parent-session variables from child processes", () => {
    const env = childEnv(
      {
        HOME: "/h",
        ANTHROPIC_API_KEY: "x",
        OPENAI_API_KEY: "x",
        OPENROUTER_API_KEY: "x",
        ANTHROPIC_AUTH_TOKEN: "x",
        ANTHROPIC_BASE_URL: "x",
        CLAUDECODE: "1",
        CLAUDE_CODE_ENTRYPOINT: "cli",
      },
      "/bin",
    );
    expect(Object.keys(env).sort()).toEqual(["HOME", "LANG", "PATH", "TERM"]);
  });
});

describe("web links", () => {
  it("hands only plain web addresses to the browser", () => {
    expect(webAddress("https://example.test/a?b=1#c")).toBe("https://example.test/a?b=1#c");
    expect(webAddress("http://localhost:3000")).toBe("http://localhost:3000/");
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "vscode://x", "https://user:pw@example.test", "docs/a.md", ""]) {
      expect(webAddress(url)).toBeUndefined();
    }
  });
});
