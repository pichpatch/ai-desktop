// The status runner with stand-in programs, none of the real CLIs.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { standIn as program } from "./stand-in";
import { findCli } from "../src/main/clis";
import { allStatuses, ask } from "../src/main/status";

const dir = mkdtempSync(join(tmpdir(), "ai-desktop-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const standIn = (name: string, script: string) => program(dir, name, script);

describe("status runner", () => {
  it("reports every CLI as not installed when none is found", async () => {
    const states = await allStatuses("/nowhere");
    expect(states.map((s) => `${s.id}:${s.state}`)).toEqual(
      ["claude", "codex", "opencode", "agy"].map((id) => `${id}:not-installed`),
    );
  });

  it("keeps a saved OpenCode key removable when the program is not found", async () => {
    const row = async (key: boolean) =>
      (await allStatuses("/nowhere", async () => ({ windows: [], note: "n", key }))).find((r) => r.id === "opencode")!.usage;
    expect(await row(true)).toMatchObject({ key: true });
    expect(await row(false)).toEqual({ windows: [], note: "" });
  });

  it("IT-8.6 gives the header the lowest remaining share of each AI, or none", async () => {
    const windows = [{ label: "5h", leftPercent: 62 }, { label: "weekly", leftPercent: 40 }];
    const rows = await allStatuses("/nowhere", async () => ({ windows, note: "", key: true }));
    expect(rows.map((r) => r.left)).toEqual([undefined, undefined, 40, undefined]);
  });

  it("reads stdout even when a warning with braces is on stderr", async () => {
    const binary = standIn("claude", `echo '{"loggedIn":true}'; echo 'warning {x}' >&2`);
    expect((await ask(findCli("claude"), binary, "/bin")).state).toBe("logged-in");
  });

  it("reads an answer given on stderr with a failing exit", async () => {
    const binary = standIn("codex", `echo 'Not logged in' >&2; exit 1`);
    expect((await ask(findCli("codex"), binary, "/bin")).state).toBe("logged-out");
  });

  it("asks OpenCode in the way its version understands", async () => {
    const list = JSON.stringify([{ id: "openai", name: "OpenAI", connections: [{ method: "oauth" }] }]);
    const two = standIn("opencode-two", `if [ "$1" = --version ]; then echo "opencode v2.0.20"; elif [ "$3" = --standalone ]; then echo '${list}'; else exit 1; fi`);
    expect(await ask(findCli("opencode"), two, "/bin")).toMatchObject({ state: "logged-in", subscriptions: ["openai"] });
    const one = standIn("opencode-one", `if [ "$1" = --version ]; then echo 1.18.34; elif [ $# = 2 ]; then echo "0 credentials"; else exit 1; fi`);
    expect((await ask(findCli("opencode"), one, "/bin")).state).toBe("logged-out");
  });

  it("shows Codex usage from its app server when logged in", async () => {
    const limits = { primary: { usedPercent: 10, windowDurationMins: 300 } };
    const answer = JSON.stringify({ id: 2, result: { rateLimits: limits } });
    standIn("codex", `if [ "$1" = app-server ]; then read a; echo '${answer}'; else echo 'Logged in using ChatGPT'; fi`);
    // Only the folder with the stand-ins is searched first; claude there is the one above.
    const rows = await allStatuses(dir);
    expect(rows.find((r) => r.id === "codex")?.usage.windows).toEqual([{ label: "5h", leftPercent: 90 }]);
  });

  it("shows Claude usage from its /usage command when signed in", async () => {
    const answer = JSON.stringify({ type: "result", result: "Current session: 25% used" });
    standIn("claude", `if [ "$1" = -p ]; then echo '${answer}'; else echo '{"loggedIn":true}'; fi`);
    const rows = await allStatuses(dir);
    expect(rows.find((r) => r.id === "claude")?.usage.windows).toEqual([{ label: "5h", leftPercent: 75 }]);
  });
});
