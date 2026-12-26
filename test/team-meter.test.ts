import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { readEvent, type RunSpec, type Update } from "../src/main/team/adapters";
import { Meter } from "../src/main/team/meter";
import type { RunResult } from "../src/main/team/runner";
import { Store } from "../src/main/team/store";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), "aid-meter-"));
  dirs.push(dir);
  return { dir, meter: new Meter(new Store(dir)) };
};

const spec = (cli: AgentCli, sessionId?: string): RunSpec => ({ role: "dev", choice: { cli, model: "m", effort: "" }, prompt: "", cwd: "/", extraDirs: [], sessionId });

/** A run that reports `updates`, and what the meter says of it while it goes. */
async function run(meter: Meter, dir: string, of: RunSpec, updates: Update[]): Promise<{ result: RunResult; during: LiveRun[] }> {
  let end!: (result: RunResult) => void;
  let during: LiveRun[] = [];
  const handle = meter.track(dir, of, () => {}, (report) => {
    updates.forEach(report);
    during = meter.running(dir).map((r) => ({ ...r }));
    return { result: new Promise<RunResult>((resolve) => (end = resolve)), stop: () => {} };
  });
  end({ reply: "ok" });
  return { result: await handle.result, during };
}

it("shows the text of a run while it goes, and adds its tokens to the role", async () => {
  const { dir, meter } = setup();
  const first = await run(meter, dir, spec("claude"), [{ live: "Hel" }, { live: "Hello" }, { tokens: 12, read: 10, write: 2 }]);
  expect(first.during).toMatchObject([{ role: "dev", text: "Hello" }]);
  expect(first.result.usage).toEqual({ read: 10, write: 2 });
  // Counts of one run are summed.
  await run(meter, dir, spec("claude"), [{ tokens: 3, read: 2, write: 1 }, { tokens: 3, read: 2, write: 1 }]);
  expect(meter.usage(dir)).toEqual({ dev: { read: 14, write: 4 } });
  expect(meter.running(dir)).toEqual([]);
});

it("counts the growth of a session that reports its whole total", async () => {
  const { dir, meter } = setup();
  const total = (read: number, write: number): Update[] => [{ session: "s" }, { tokens: read + write, read, write, total: true }];
  expect((await run(meter, dir, spec("codex"), total(100, 10))).result.usage).toEqual({ read: 100, write: 10 });
  expect((await run(meter, dir, spec("codex", "s"), total(150, 15))).result.usage).toEqual({ read: 50, write: 5 });
  expect(meter.usage(dir)).toEqual({ dev: { read: 150, write: 15 } });
});

it("does not count the whole past of a session it sees for the first time", async () => {
  const { dir, meter } = setup();
  const old = await run(meter, dir, spec("codex", "old"), [{ tokens: 900, read: 800, write: 100, total: true }]);
  expect(old.result.usage).toBeUndefined();
  expect(meter.usage(dir)).toEqual({});
});

it("reads the pieces of a Claude reply, not those of its helpers", () => {
  const piece = (event: object, parent?: string) => readEvent("claude", { type: "stream_event", event, parent_tool_use_id: parent ?? null });
  expect(piece({ type: "content_block_start", content_block: { type: "text" } })).toEqual([{ delta: "", start: true }]);
  expect(piece({ type: "content_block_delta", delta: { type: "text_delta", text: "hi" } })).toEqual([{ delta: "hi" }]);
  expect(piece({ type: "content_block_delta", delta: { type: "input_json_delta", partial_json: "{" } })).toEqual([]);
  expect(piece({ type: "content_block_delta", delta: { type: "text_delta", text: "x" } }, "toolu_1")).toEqual([]);
});

it("takes Claude's context window from its reply, and the size from the role's own request only", () => {
  const result = readEvent("claude", { type: "result", subtype: "success", result: "ok", modelUsage: { "claude-opus-5-6": { contextWindow: 1_000_000 } } });
  expect(result).toContainEqual({ windows: { "claude-opus-5-6": 1_000_000 } });
  const helper = { type: "assistant", parent_tool_use_id: "toolu_1", message: { usage: { input_tokens: 9 }, content: [] } };
  expect(readEvent("claude", helper)).toEqual([]);
});
