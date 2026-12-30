import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TeamBridge } from "../src/main/team/bridge";
import { handle, TOOLS, viaSocket } from "../src/main/team/mcp-server";

const open: TeamBridge[] = [];
afterEach(() => open.splice(0).forEach((b) => b.close()));

async function bridge() {
  const b = new TeamBridge();
  open.push(b);
  await b.listen();
  return b;
}

describe("team tools over MCP", () => {
  it("answers initialize, tools/list and ignores notifications", async () => {
    const forward = async () => ({ text: "" });
    expect(await handle(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }), forward)).toMatchObject({
      id: 1,
      result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } },
    });
    expect(await handle(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }), forward)).toBeUndefined();
    const list: any = await handle(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }), forward);
    expect(list.result.tools.map((t: any) => t.name)).toEqual(["team_react", "team_ask", "team_done", "team_outcome", "team_search", "team_read"]);
    expect(TOOLS.every((t) => t.inputSchema.type === "object")).toBe(true);
  });

  it("forwards a tool call and returns the app's text, or marks an error", async () => {
    const seen: unknown[] = [];
    const ok: any = await handle(
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "team_ask", arguments: { to: "qa", question: "q" } } }),
      async (tool, args) => (seen.push([tool, args]), { text: "Topic 1 opened." }),
    );
    expect(seen).toEqual([["team_ask", { to: "qa", question: "q" }]]);
    expect(ok.result.content[0].text).toBe("Topic 1 opened.");
    const bad: any = await handle(
      JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "team_done", arguments: { topic: 9 } } }),
      async () => ({ error: "No such topic." }),
    );
    expect(bad.result.isError).toBe(true);
    const unknown: any = await handle(JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "rm" } }), async () => ({}));
    expect(unknown.error.code).toBe(-32602);
    expect(((await handle("not json", async () => ({}))) as any).error.code).toBe(-32700);
  });
});

describe("the bridge", () => {
  it("tells the handler who called, and refuses a token it does not know", async () => {
    const calls: unknown[] = [];
    const b = await bridge();
    const token = b.register({ role: "dev", kind: "main" }, async (tool, args) => (calls.push([tool, args]), "ok"));
    expect(await viaSocket(b.path, token)("team_ask", { to: "qa" })).toEqual({ text: "ok" });
    expect(calls).toEqual([["team_ask", { to: "qa" }]]);
    expect(await viaSocket(b.path, "wrong")("team_ask", {})).toEqual({ error: "This run may not use the team tools." });
    b.release(token);
    expect(await viaSocket(b.path, token)("team_ask", {})).toEqual({ error: "This run may not use the team tools." });
    expect(calls).toHaveLength(1);
  });

  it("turns a handler error into an error answer", async () => {
    const b = await bridge();
    const token = b.register({ role: "qa", kind: "fork", topic: 1 }, async () => {
      throw new Error("A fork may not ask.");
    });
    expect(await viaSocket(b.path, token)("team_ask", {})).toEqual({ error: "A fork may not ask." });
  });

  // A named pipe on Windows is no file; there the token alone guards it.
  it.skipIf(process.platform === "win32")("makes a socket only you can use", async () => {
    const b = await bridge();
    expect(statSync(b.path).mode & 0o077).toBe(0);
  });

  it("reports an unreachable app instead of hanging", async () => {
    expect(await viaSocket("/nonexistent/x.sock", "t")("team_ask", {})).toMatchObject({ error: expect.stringContaining("not reachable") });
  });

  const built = join(__dirname, "../dist/main/team/mcp-server.js");
  // Needs `pnpm build`; shown as skipped without it, never as passed.
  it.skipIf(!existsSync(built))("works end to end through the real server process", async () => {
    const calls: unknown[] = [];
    const b = await bridge();
    const token = b.register({ role: "dev", kind: "main" }, async (tool, args) => (calls.push(["dev", tool, args]), "Topic 7 opened."));
    const child = spawn(process.execPath, [built], { env: { ...process.env, TEAM_SOCKET: b.path, TEAM_TOKEN: token }, stdio: ["pipe", "pipe", "inherit"] });
    const lines: string[] = [];
    child.stdout.setEncoding("utf8").on("data", (c: string) => lines.push(...c.split("\n").filter(Boolean)));
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "team_ask", arguments: { to: "qa", question: "q" } } }) + "\n");
    for (let n = 0; n < 200 && lines.length < 2; n++) await new Promise((r) => setTimeout(r, 25));
    child.kill();
    expect(lines.map((l) => JSON.parse(l).id)).toEqual([1, 2]);
    expect(JSON.parse(lines[1]).result.content[0].text).toBe("Topic 7 opened.");
    expect(calls).toEqual([["dev", "team_ask", { to: "qa", question: "q" }]]);
  });
});
