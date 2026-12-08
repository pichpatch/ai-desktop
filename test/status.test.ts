// The status runner with stand-in programs, none of the real CLIs.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { findCli } from "../src/main/clis";
import { allStatuses, ask } from "../src/main/status";

const dir = mkdtempSync(join(tmpdir(), "ai-desktop-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function standIn(name: string, script: string): string {
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  chmodSync(file, 0o755);
  return file;
}

describe("status runner", () => {
  it("reports every CLI as not installed when none is found", async () => {
    const states = await allStatuses("/nowhere");
    expect(states.map((s) => `${s.id}:${s.state}`)).toEqual(
      ["claude", "codex", "opencode", "agy"].map((id) => `${id}:not-installed`),
    );
  });

  it("reads stdout even when a warning with braces is on stderr", async () => {
    const binary = standIn("claude", `echo '{"loggedIn":true}'; echo 'warning {x}' >&2`);
    expect((await ask(findCli("claude"), binary, "/bin")).state).toBe("logged-in");
  });

  it("reads an answer given on stderr with a failing exit", async () => {
    const binary = standIn("codex", `echo 'Not logged in' >&2; exit 1`);
    expect((await ask(findCli("codex"), binary, "/bin")).state).toBe("logged-out");
  });

  it("shows Codex usage from its app server when logged in", async () => {
    const limits = { primary: { usedPercent: 10, windowDurationMins: 300 } };
    const answer = JSON.stringify({ id: 2, result: { rateLimits: limits } });
    standIn("codex", `if [ "$1" = app-server ]; then read a; echo '${answer}'; else echo 'Logged in using ChatGPT'; fi`);
    // Only the folder with the stand-ins is searched first; claude there is the one above.
    const rows = await allStatuses(dir);
    expect(rows.find((r) => r.id === "codex")?.usage.windows).toEqual([{ label: "5h", leftPercent: 90 }]);
  });
});
