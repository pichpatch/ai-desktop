// Finding and reading earlier messages: what is found, and above all what a role may not see.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LookBack } from "../src/main/team/look-back";
import { Store } from "../src/main/team/store";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

let minute = 0;
const say = (from: string, text: string, more: object = {}) => ({ at: new Date(Date.UTC(2026, 0, 1, 0, minute++)).toISOString(), from, text, kind: "message", ...more });

function make() {
  const root = mkdtempSync(join(tmpdir(), "aid-look-"));
  roots.push(root);
  const store = new Store(root);
  const project = store.createProject("Demo", "", root);
  const other = store.createProject("Other", "", root);
  const chat = (id: string, entries: unknown, of = project) => store.write(join(store.sessionDir(of, id), "conversation.yaml"), entries);
  for (const p of [project, project, other]) store.createSession(p);
  return { store, project, other, chat, look: new LookBack(store, project) };
}
/** The chat and number of each result. */
const places = (text: string) => [...text.matchAll(/^- chat (\S+?)(?: "[^"]*")?, message (\d+),/gm)].map(([, chat, number]) => `${chat}/${number}`);

describe("team_search", () => {
  it("finds messages with every word, in any chat of the project, newest first", () => {
    const { store, project, chat, look } = make();
    chat("session-1", [say("you", "The invoice retry LIMIT is seven"), say("dev", "Limit of the invoice: noted")]);
    chat("project", [say("qa", "retry the invoice, up to the limit")]);
    store.renameSession(project, "session-1", "Billing");
    const text = look.search("dev", { words: "invoice limit" });
    expect(places(text)).toEqual(["project/1", "session-1/2", "session-1/1"]);
    expect(text).toContain('- chat session-1 "Billing", message 1, the owner, 2026-01-01: The invoice retry LIMIT is seven');
    expect(places(look.search("dev", { words: "invoice limit", chat: "session-1" }))).toEqual(["session-1/2", "session-1/1"]);
  });

  it("gives the nearest when no message has every word, and says when nothing is found", () => {
    const { chat, look } = make();
    chat("session-1", [say("you", "blue button"), say("you", "blue round button"), say("you", "a square")]);
    const text = look.search("dev", { words: "blue round nonsense" });
    expect(places(text)).toEqual(["session-1/2", "session-1/1"]);
    expect(text).toContain("0 messages with all the words");
    // The question itself has every word: it does not hide the answer.
    chat("session-2", [say("you", "Which round button was blue?")]);
    expect(places(look.search("dev", { words: "which round blue" }))).toEqual(["session-2/1", "session-1/2", "session-1/1"]);
    expect(look.search("dev", { words: "zebra" })).toContain("Nothing found");
    for (const words of [undefined, "", "  ", 7, null]) expect(() => look.search("dev", { words })).toThrow("Give the words");
    expect(() => look.search("dev", undefined)).toThrow("Give the words");
  });

  it("finds Thai, which has no spaces between words", () => {
    const { chat, look } = make();
    chat("session-1", [say("you", "กำหนดส่งงานคือวันศุกร์")]);
    expect(places(look.search("dev", { words: "ส่งงาน" }))).toEqual(["session-1/1"]);
  });

  it("gives at most 20 short lines, and a copied chat's messages once", () => {
    const { chat, look } = make();
    const many = Array.from({ length: 30 }, (_, n) => say("dev", `${"x ".repeat(3000)}needle ${n}\n\nmore ${"y ".repeat(3000)}`));
    chat("session-1", many);
    chat("session-2", [...many, say("you", "needle in the fork")]);
    const text = look.search("dev", { words: "needle" });
    expect(places(text)).toHaveLength(20);
    expect(places(text).slice(0, 2)).toEqual(["session-2/31", "session-1/30"]);
    expect(text).toContain("newest 20 of 31");
    expect(text.length).toBeLessThan(7000);
  });
});

describe("what a role may not see", () => {
  it("another role's private chat, in a search, by number, or as a neighbour", () => {
    const { chat, look } = make();
    chat("session-1", [
      say("you", "shared before"),
      say("you", "@qa the secret plan", { dm: "qa", to: ["qa"] }),
      say("qa", "secret understood", { dm: "qa", to: [] }),
      say("dev", "shared after"),
    ]);
    expect(look.search("dev", { words: "secret" })).toContain("Nothing found");
    expect(() => look.read("dev", { chat: "session-1", message: 2 })).toThrow("no message 2 that you may read");
    const near = look.read("dev", { chat: "session-1", message: 1 });
    expect(near).toContain("shared after");
    expect(near).not.toContain("secret");
    expect(places(look.search("qa", { words: "secret" }))).toEqual(["session-1/3", "session-1/2"]);
    // Read from the private chat, its neighbours are that chat's.
    const own = look.read("qa", { chat: "session-1", message: 2 });
    expect(own).toContain("secret understood");
    expect(own).not.toContain("shared");
  });

  it("another project, however the chat is named", () => {
    const { chat, other, look } = make();
    chat("session-1", [say("you", "of the other project")], other);
    expect(look.search("dev", { words: "project" })).toContain("Nothing found");
    for (const name of ["../other/session-1", `${other}/session-1`, "session-9", "..", "", 5, null, {}]) {
      expect(() => look.search("dev", { words: "project", chat: name })).toThrow("no such chat");
      expect(() => look.read("dev", { chat: name, message: 1 })).toThrow("no such chat");
    }
    expect(() => look.read("dev", {})).toThrow("no such chat");
  });
});

describe("team_read", () => {
  it("gives the message with whole neighbours, up to about 2,000 characters", () => {
    const { chat, look } = make();
    chat("session-1", Array.from({ length: 21 }, (_, n) => say("dev", `number ${n + 1} ${"z".repeat(300)}`)));
    const text = look.read("dev", { chat: "session-1", message: 11 });
    expect([...text.matchAll(/^\[message (\d+),/gm)].map((m) => Number(m[1]))).toEqual([9, 10, 11, 12, 13]);
    expect(text).toContain("Earlier: message 8. Later: message 14.");
    expect(text.length).toBeLessThan(2400);
    expect(look.read("dev", { chat: "session-1", message: "1" })).toContain("number 1 ");
    for (const message of [0, 22, -1, 1.5, "x", undefined]) expect(() => look.read("dev", { chat: "session-1", message })).toThrow("no message");
  });

  it("reads a message with its thread, and a reply with its question", () => {
    const { chat, look } = make();
    chat("project", [say("you", "Which database?"), say("you", "Another matter"), say("dev", "Postgres", { thread: 0 }), say("qa", "Agreed", { thread: 0 })]);
    for (const message of [1, 3, 4]) {
      const text = look.read("dev", { chat: "project-chat", message });
      for (const part of ["Which database?", "Postgres", "Agreed"]) expect(text).toContain(part);
      expect(text).not.toContain("Another matter");
    }
    expect(look.read("dev", { chat: "project", message: 2 })).not.toContain("Postgres");
  });

  it("gives a long message in parts that lose nothing", () => {
    const { chat, look } = make();
    const long = Array.from({ length: 200 }, (_, n) => `line ${n} of a long report`).join("\n");
    chat("session-1", [say("you", "before"), say("dev", long)]);
    let all = "";
    for (let part = 1; part <= 3; part++) all += `${look.read("dev", { chat: "session-1", message: 2, part }).split(/part \d of 3\..*\n/)[1]}\n`;
    expect(all.trim()).toBe(long);
    expect(() => look.read("dev", { chat: "session-1", message: 2, part: 4 })).toThrow("3 parts");
    expect(look.read("dev", { chat: "session-1", message: 1 })).toContain("long: read message 2");
  });
});

it("a damaged chat does not hide the others, wrong entries are left out, and a change is seen", () => {
  const { store, project, chat, look } = make();
  chat("session-1", [null, "x", { kind: "message" }, { kind: "notice", from: "app", text: "word", at: "" }, say("you", "a word"), { kind: "message", from: "dev", text: "word", to: "qa", dm: "qa" }]);
  writeFileSync(join(store.sessionDir(project, "session-2"), "conversation.yaml"), "a: [");
  const text = look.search("dev", { words: "word" });
  // Written by dev, so its own, though in qa's private chat.
  expect(places(text).sort()).toEqual(["session-1/5", "session-1/6"]);
  expect(text).toContain("Could not be read: session-2");
  expect(() => look.read("dev", { chat: "session-2", message: 1 })).toThrow("cannot be read");
  chat("session-2", [say("you", "a new word")]);
  expect(places(look.search("dev", { words: "new word" }))[0]).toBe("session-2/1");
});
