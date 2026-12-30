// Staying awake and opening at sign-in, with a stand-in for the system.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { Computer, launchAgent, type Machine } from "../src/main/computer";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

function make(platform: NodeJS.Platform) {
  const root = mkdtempSync(join(tmpdir(), "aid-computer-"));
  roots.push(root);
  const state = { holds: 0, listed: false, allowed: true, sets: 0 };
  const machine: Machine = {
    platform,
    home: root,
    program: { path: "/apps/Electron", args: ["/my code/ai & desktop"] },
    stayAwake: () => (state.holds++, () => void state.holds--),
    signIn: { get: () => ({ listed: state.listed, allowed: state.allowed }), set: (on) => void ((state.listed = on), state.sets++) },
  };
  return { root, state, machine, file: join(root, "computer.yaml"), plist: join(root, "Library", "LaunchAgents", "com.pichpatch.ai-desktop.plist"), open: () => new Computer(root, machine) };
}

describe("staying awake", () => {
  it("is off at first, holds once however often it is turned on, and is remembered", () => {
    const { open, state, file } = make("win32");
    const first = open();
    first.resume();
    expect(first.view()).toEqual({ awake: false, signIn: false, canSignIn: true });
    expect(existsSync(file)).toBe(false);
    first.set("awake", true);
    expect(first.set("awake", true).awake).toBe(true);
    expect(state.holds).toBe(1);
    expect(parse(readFileSync(file, "utf8"))).toEqual({ awake: true });
    expect(first.set("awake", false).awake).toBe(false);
    expect(state.holds).toBe(0);
    first.set("awake", true);
    const second = open();
    second.resume();
    expect(second.view().awake).toBe(true);
  });
});

describe("opening at sign-in", () => {
  it("on Windows uses its own list, and shows what Task Manager says", () => {
    const { open, state, file } = make("win32");
    const computer = open();
    expect(computer.set("signIn", true).signIn).toBe(true);
    state.allowed = false;
    expect(computer.view().signIn).toBe(false);
    // Switched off in Task Manager stays off.
    open().resume();
    expect(state.sets).toBe(1);
    // An entry that names a program that has moved is written again.
    state.listed = false;
    open().resume();
    expect(state.sets).toBe(2);
    computer.set("signIn", false);
    open().resume();
    expect(state.listed).toBe(false);
    expect(parse(readFileSync(file, "utf8"))).toEqual({ signIn: false });
  });

  it("on macOS writes a file that names the program, and follows it when it moves", () => {
    const { open, machine, plist, state } = make("darwin");
    const computer = open();
    expect(computer.set("signIn", true).signIn).toBe(true);
    expect(readFileSync(plist, "utf8")).toBe(launchAgent(machine.program));
    expect(launchAgent(machine.program)).toContain("<string>/apps/Electron</string>\n    <string>/my code/ai &amp; desktop</string>");
    machine.program = { path: "/new/Electron", args: [] };
    expect(computer.view().signIn).toBe(false);
    open().resume();
    expect(computer.view().signIn).toBe(true);
    expect(readFileSync(plist, "utf8")).toContain("/new/Electron");
    expect(computer.set("signIn", false).signIn).toBe(false);
    expect(existsSync(plist)).toBe(false);
    computer.set("signIn", false);
    expect(state.sets).toBe(0);
  });

  it("is not offered elsewhere, and nothing else can be set", () => {
    const { open } = make("linux");
    expect(open().view().canSignIn).toBe(false);
    expect(() => open().set("signIn", true)).toThrow("Unknown setting");
    expect(() => open().set("on", true)).toThrow("Unknown setting");
  });
});

it("a damaged file is kept, and says so", () => {
  const { open, file, state } = make("win32");
  writeFileSync(file, "a: [");
  open().resume();
  expect(() => open().set("awake", true)).toThrow("cannot be read");
  expect(readFileSync(file, "utf8")).toBe("a: [");
  expect(state.holds).toBe(0);
});
