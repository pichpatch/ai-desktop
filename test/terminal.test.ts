// The terminal lifecycle, with real processes but none of the CLIs.
import { tmpdir } from "node:os";
import { afterAll, describe, expect, it } from "vitest";
import { SH, WINDOWS } from "./stand-in";
import { hasTerminal, spawnTerminal, stopAllTerminals, stopTerminal, writeTerminal } from "../src/main/terminal";

const ENV = { PATH: WINDOWS ? process.env.PATH! : "/usr/bin:/bin", TERM: "xterm-256color" };

function start(script: string) {
  let output = "";
  let exit!: (code: number) => void;
  const exited = new Promise<number>((resolve) => (exit = resolve));
  const session = spawnTerminal(SH, ["-c", script], tmpdir(), ENV, -5, "x", {
    data: (_n, data) => (output += data),
    exit: (_n, code) => exit(code),
  });
  const until = async (text: string) => {
    for (let i = 0; i < 200 && !output.includes(text); i++) await new Promise((r) => setTimeout(r, 20));
    expect(output).toContain(text);
  };
  return { session, exited, until };
}

afterAll(() => stopAllTerminals());

describe("terminal", () => {
  it("passes input through, with a usable size when the window sends nonsense", async () => {
    const t = start("stty size; read line; echo got-$line");
    await t.until("30 100");
    writeTerminal(t.session + 1, "wrong\n");
    writeTerminal(t.session, "hello\n");
    await t.until("got-hello");
    expect(await t.exited).toBe(0);
    expect(hasTerminal()).toBe(false);
  });

  it("forces a program that ignores the stop signal", async () => {
    const t = start("trap '' HUP; echo ready; sleep 60");
    await t.until("ready");
    await stopTerminal(t.session);
    await t.exited;
    expect(hasTerminal()).toBe(false);
  }, 10_000);

  it("ignores a stop for another session, and replaces the open terminal", async () => {
    const first = start("echo one; sleep 60");
    await first.until("one");
    await stopTerminal(first.session + 100);
    expect(hasTerminal()).toBe(true);
    const second = start("echo two; sleep 60");
    await first.exited;
    await second.until("two");
    await stopAllTerminals();
    await second.exited;
    expect(hasTerminal()).toBe(false);
  }, 10_000);
});
