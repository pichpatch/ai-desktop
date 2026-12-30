// The team in a browser: who is refused, what a page may ask for, and what it is sent. The requests
// are real ones over HTTP; no real model, CLI or Cloudflare is used.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as ask, type IncomingMessage } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { TeamApp } from "../src/main/team/app";
import { ROLES } from "../src/main/team/roles";
import { OWNER_CALLS } from "../src/main/web/calls";
import { type Doors, WebServer } from "../src/main/web/server";
import { WebSwitch } from "../src/main/web/switch";

const ends: (() => unknown)[] = [];
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
});

const PAGE = "11111111-1111-4111-8111-111111111111";
const PHONE = "22222222-2222-4222-8222-222222222222";
const HOST = "ai.example.com";

/** A project with two features, and the built page's folder. */
function app() {
  const root = mkdtempSync(join(tmpdir(), "aid-web-"));
  const home = join(root, "app");
  const skills = join(root, "skills");
  const folder = join(root, "page");
  for (const role of ROLES) {
    mkdirSync(join(skills, role), { recursive: true });
    writeFileSync(join(skills, role, "SKILL.md"), `# ${role}\n`);
  }
  mkdirSync(join(folder, "vendor"), { recursive: true });
  cpSync("src/renderer/index.html", join(folder, "index.html"));
  writeFileSync(join(folder, "web.js"), "// web");
  writeFileSync(join(folder, "vendor", "xterm.css"), "/* x */");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "settings.yaml"), stringify({ skillsFolder: skills }));
  let server: WebServer | undefined;
  const team = new TeamApp(home, () => server?.changed(), () => {}, join(root, "home"));
  ends.push(() => rmSync(root, { recursive: true, force: true }), () => team.shutdown());
  (team as any).ready = async () => ({ ok: true, why: "" });
  (team as any).run = () => ({ result: Promise.resolve({ reply: "ok", sessionId: "s" }), stop: () => {} });
  const window = team.join();
  team.pickFolder(window, root);
  team.createProject(window, "Demo", "");
  team.createSession(window, "demo");
  return { root, home, folder, team, window, use: (made: WebServer) => (server = made) };
}

async function make(web?: Doors["web"]) {
  const base = app();
  const server = new WebServer(base.team, base.folder, async () => [], { port: 0, web });
  base.use(server);
  await server.start();
  ends.push(() => server.stop());
  const port = Number(new URL(server.address).port);
  const key = server.link.split("#key=")[1];
  /** One request; `headers` replace the ones our own page sends, and undefined takes one away. */
  const raw = (path: string, method: string, headers: Record<string, string | undefined> = {}, body = "[]") =>
    new Promise<IncomingMessage>((resolve, reject) => {
      const all = { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, "Content-Type": "application/json", "X-Key": key, "X-Page": PAGE, ...headers };
      const sent = ask({ host: "127.0.0.1", port, path, method, headers: Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)) as Record<string, string> }, resolve);
      sent.on("error", reject);
      sent.end(method === "POST" ? body : undefined);
    });
  const read = async (response: IncomingMessage) => {
    let text = "";
    for await (const chunk of response) text += chunk;
    return { status: response.statusCode, headers: response.headers, text };
  };
  const get = async (path: string, headers = {}) => read(await raw(path, "GET", headers));
  const call = async (name: string, args: unknown[] = [], headers = {}) => {
    const { status, text } = await read(await raw(`/call/${name}`, "POST", headers, JSON.stringify(args)));
    return { status, ...(JSON.parse(text) as { result?: any; error?: string }) };
  };
  return { ...base, server, port, key, raw, read, get, call };
}

describe("who is refused", () => {
  it("another name for this computer, another page, another method", async () => {
    const { port, call, get, raw, server } = await make();
    expect((await call("view")).status).toBe(200);
    // "localhost" can lead to another program on ::1, so the link must not say it.
    expect(server.link).toMatch(/^http:\/\/127\.0\.0\.1:/);
    expect((await get("/", { Host: `localhost:${port}` })).status).toBe(421);
    expect((await get("/", { Host: `evil.example.com:${port}` })).status).toBe(421);
    expect((await call("view", [], { Host: "evil.example.com", Origin: "http://evil.example.com" })).status).toBe(421);
    for (const Origin of [undefined, "null", "http://localhost:3000", `https://127.0.0.1:${port}`, `http://localhost:${port}`]) {
      expect((await call("view", [], { Origin })).status).toBe(403);
    }
    expect((await raw("/call/view", "PUT")).statusCode).toBe(405);
    expect((await raw("/call/view", "OPTIONS")).statusCode).toBe(405);
  });

  it("a request without the key, for the calls and the news", async () => {
    const { call, raw, team, server } = await make();
    for (const key of [undefined, "", "wrong", "x".repeat(43)]) {
      expect((await call("view", [], { "X-Key": key })).status).toBe(401);
      expect((await raw("/events", "POST", { "X-Key": key })).statusCode).toBe(401);
    }
    expect((await call("send", ["hello", null, { project: "demo", session: "session-1" }], { "X-Key": "wrong" })).status).toBe(401);
    expect(team.view(team.join()).projects).toHaveLength(1);
    expect(server.watched).toBe(false);
  });

  it("at the web address: everything, the page's files too, without a login", async () => {
    const until = Date.now() + 60_000;
    const { call, get, raw } = await make({ host: HOST, access: { check: async (token) => (token === "good" ? until : undefined) } });
    const web = { Host: HOST, Origin: `https://${HOST}`, "X-Key": undefined };
    expect((await get("/", web)).status).toBe(401);
    expect((await call("view", [], web)).status).toBe(401);
    expect((await raw("/events", "POST", web)).statusCode).toBe(401);
    const signed = { ...web, "Cf-Access-Jwt-Assertion": "good" };
    expect((await get("/", signed)).status).toBe(200);
    expect((await call("view", [], signed)).status).toBe(200);
    expect((await call("view", [], { ...signed, Origin: "https://evil.example.com" })).status).toBe(403);
    // Neither door's key opens the other one.
    expect((await call("view", [], { "X-Key": undefined, "Cf-Access-Jwt-Assertion": "good" })).status).toBe(401);
  });

  it("the web address when it is not set up", async () => {
    const { get } = await make();
    expect((await get("/", { Host: HOST })).status).toBe(421);
  });

  it("a page that does not say which it is, and a body that is not JSON or too long", async () => {
    const { call, raw } = await make();
    expect((await call("view", [], { "X-Page": undefined })).status).toBe(400);
    expect((await call("view", [], { "Content-Type": "text/plain" })).status).toBe(415);
    expect((await raw("/call/view", "POST", {}, "{")).statusCode).toBe(400);
    expect((await raw("/call/view", "POST", {}, "{}")).statusCode).toBe(400);
    expect((await call("send", ["x".repeat(300_000)])).status).toBe(413);
  });
});

describe("what a page may ask for", () => {
  it("nothing but the list: every other function of the team is refused", async () => {
    const { call, team } = await make();
    const all = [...Object.getOwnPropertyNames(TeamApp.prototype), ...Object.keys(team), "deleteSession", "addAccount", "setModels", "web-set", "terminal-start", "__proto__", "toString"];
    const refused = [...new Set(all)].filter((name) => !OWNER_CALLS.has(name));
    expect(refused).toEqual(expect.arrayContaining(["createProject", "pickFolder", "deleteSession", "addAccount", "setModels", "setSkillsFolder", "saveRole", "settings", "saveCommand", "shutdown"]));
    for (const name of refused) expect((await call(name, ["demo", "session-1"])).status, name).toBe(403);
    expect(team.view(team.join()).projects[0].sessions).toEqual(["session-1", "session-2"]);
  });

  it("only its own files", async () => {
    const { get } = await make();
    const page = await get("/");
    expect(page.status).toBe(200);
    // Its own functions come before every other script, and the policy is the header's.
    expect(page.text.indexOf('src="web.js"')).toBeGreaterThan(0);
    expect(page.text.indexOf('src="web.js"')).toBeLessThan(page.text.indexOf('src="vendor/xterm.js"'));
    expect(page.text).not.toContain("http-equiv");
    expect(page.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(page.headers["content-security-policy"]).toContain("script-src 'self';");
    expect((await get("/vendor/xterm.css")).status).toBe(200);
    for (const path of ["/../app/settings.yaml", "/vendor/../../app/settings.yaml", "/%2e%2e/app/settings.yaml", "/..%5capp%5csettings.yaml", "/settings.yaml", "//etc/passwd"]) {
      expect((await get(path)).status, path).toBe(404);
    }
  });

  it("a real project and chat only", async () => {
    const { call } = await make();
    for (const [project, session] of [["demo", "../../x"], ["..", "session-1"], ["demo", "session-9"], [null, {}]]) {
      expect((await call("openSession", [project, session])).status).toBe(400);
    }
    expect((await call("send", ["hello"])).error).toContain("which chat");
    expect((await call("send", ["hello", null, { project: "demo", session: "session-9" }])).status).toBe(400);
  });
});

describe("two pages", () => {
  it("keep their own chat, find it again, and a message lands where it was written", async () => {
    const { call, team, window } = await make();
    team.openSession(window, "demo", "session-1");
    const phone = { "X-Page": PHONE };
    await call("openSession", ["demo", "session-1"]);
    await call("openSession", ["demo", "session-2"], phone);
    expect((await call("view")).result.open.session).toBe("session-1");
    await call("send", ["from the phone", null, { project: "demo", session: "session-2" }], phone);
    expect(team.view(window).open!.chat).toEqual([]);
    const { open } = (await call("view", [], phone)).result;
    expect(open.chat[0]).toMatchObject({ from: "you", text: "from the phone" });
    expect(team.view(window).open!.session).toBe("session-1");
  });

  it("are told of changes, and an end of the login or the switch ends that", async () => {
    let until = Date.now() + 60_000;
    const { call, raw, server, team, window } = await make({ host: HOST, access: { check: async () => until } });
    const heard = (response: IncomingMessage) => {
      const state = { text: "", ended: false };
      response.on("data", (chunk) => (state.text += chunk));
      response.on("close", () => (state.ended = true));
      response.on("error", () => {});
      return state;
    };
    const stream = await raw("/events", "POST");
    expect(stream.headers["content-type"]).toBe("text/event-stream");
    const news = heard(stream);
    await call("openSession", ["demo", "session-1"]);
    server.live();
    server.ran();
    await expect.poll(() => news.text).toContain('{"type":"ran"}');
    expect(news.text).toContain('{"type":"live","runs":[]}');
    const before = news.text.split('"changed"').length;
    team.openSession(window, "demo", "session-2");
    await expect.poll(() => news.text.split('"changed"').length).toBeGreaterThan(before);
    expect(server.watched).toBe(true);

    until = Date.now() + 150;
    const short = heard(await raw("/events", "POST", { Host: HOST, Origin: `https://${HOST}`, "X-Page": PHONE }));
    await expect.poll(() => short.ended).toBe(true);
    expect(news.ended).toBe(false);
    await server.stop();
    await expect.poll(() => news.ended).toBe(true);
  });
});

describe("a page that misbehaves", () => {
  const big = () => [{ text: "x".repeat(20_000) }];

  it("and does not read what it is sent is cut off, before it fills the memory", async () => {
    const { raw, server, team } = await make();
    (team as any).live = big;
    (await raw("/events", "POST")).on("error", () => {});
    expect(server.watched).toBe(true);
    let held = 0;
    for (let i = 0; i < 3000 && server.watched; i++) {
      server.live();
      for (let j = 0; j < 200; j++) server.changed();
      for (const page of (server as any).pages.values()) for (const stream of page.streams) held = Math.max(held, stream.writableLength);
      await new Promise((done) => setTimeout(done, 1));
    }
    expect(server.watched).toBe(false);
    expect(held).toBeLessThan(1_100_000);
  });

  it("is sent nothing more once its login has ended, also when it has not read the rest", async () => {
    let until = Date.now() + 60_000;
    const { raw, server, team } = await make({ host: HOST, access: { check: async () => until } });
    (team as any).live = big;
    until = Date.now() + 300;
    (await raw("/events", "POST", { Host: HOST, Origin: `https://${HOST}` })).on("error", () => {});
    const [stream] = [...(server as any).pages.values()][0].streams;
    // An error here has no listener in the app: it would end the whole app.
    const errors: string[] = [];
    stream.on("error", (error: NodeJS.ErrnoException) => errors.push(error.code ?? error.message));
    while (!stream.writableEnded && !stream.destroyed) {
      if (stream.writableLength < 500_000) server.live();
      await new Promise((done) => setTimeout(done, 1));
    }
    server.live();
    server.changed();
    (server as any).tick();
    await new Promise((done) => setTimeout(done, 50));
    expect(errors).toEqual([]);
    expect(server.watched).toBe(false);
  });

  it("and hangs up while its login is checked is not kept", async () => {
    let checked: (until: number) => void = () => {};
    const { port, server } = await make({ host: HOST, access: { check: () => new Promise((done) => (checked = done)) } });
    const sent = ask({ host: "127.0.0.1", port, path: "/events", method: "POST", headers: { Host: HOST, Origin: `https://${HOST}`, "X-Page": PHONE } });
    sent.on("error", () => {});
    const connected = new Promise<any>((done) => (server as any).server.once("request", (request: IncomingMessage) => done(request.socket)));
    sent.end();
    const socket = await connected;
    const closed = new Promise((done) => socket.once("close", done));
    sent.destroy();
    await closed;
    checked(Date.now() + 60_000);
    await new Promise((done) => setTimeout(done, 50));
    expect(server.watched).toBe(false);
  });

  it("does not stop the others when its feature was deleted on disk", async () => {
    const { raw, server, team } = await make();
    let text = "";
    (await raw("/events", "POST")).on("error", () => {}).resume();
    (await raw("/events", "POST", { "X-Page": PHONE })).on("error", () => {}).on("data", (chunk) => (text += chunk));
    let asked = 0;
    (team as any).live = () => {
      if (!asked++) throw new Error("Unknown session");
      return [];
    };
    server.live();
    await expect.poll(() => text).toContain('"live"');
  });

  it("asks to compact a role that does not exist: the chat says so", async () => {
    const { call } = await make();
    await call("openSession", ["demo", "session-1"]);
    const lost: unknown[] = [];
    const listen = (error: unknown) => lost.push(error);
    process.on("unhandledRejection", listen);
    ends.push(() => process.off("unhandledRejection", listen));
    expect((await call("act", ["compact", "nobody"])).status).toBe(200);
    await expect.poll(async () => JSON.stringify((await call("view")).result.open.chat)).toContain("nobody was not compacted");
    expect(lost).toEqual([]);
  });

  it("and opens the news again and again keeps only the last few", async () => {
    const { raw, server } = await make();
    for (let i = 0; i < 12; i++) (await raw("/events", "POST")).on("error", () => {}).resume();
    const [page] = [...(server as any).pages.values()];
    await expect.poll(() => page.streams.size).toBeLessThanOrEqual(4);
    expect(server.watched).toBe(true);
  });
});

describe("the switch", () => {
  const free = () =>
    new Promise<number>((resolve) => {
      const probe = createServer().listen(0, "127.0.0.1", () => {
        const { port } = probe.address() as { port: number };
        probe.close(() => resolve(port));
      });
    });

  it("is off at first, and remembers what you chose", async () => {
    const { team, home, folder } = app();
    const file = join(home, "web.yaml");
    const first = new WebSwitch(team, home, folder, async () => []);
    await first.resume();
    expect(first.view()).toEqual({ on: false, address: "", problem: "" });
    expect(first.link).toBe("");
    const port = await free();
    writeFileSync(file, stringify({ port }));
    const on = await first.set(true);
    expect(on).toEqual({ on: true, address: `http://127.0.0.1:${port}/`, problem: "" });
    // The key is only in the link, and is another one after a restart.
    const { link } = first;
    expect(readFileSync(file, "utf8")).not.toContain(link.split("=")[1]);
    await first.stop();
    const second = new WebSwitch(team, home, folder, async () => []);
    ends.push(() => second.stop());
    await second.resume();
    expect(second.view().on).toBe(true);
    expect(second.link).not.toBe(link);
    await second.set(false);
    expect(parse(readFileSync(file, "utf8"))).toEqual({ port, on: false });
  });

  it("says why it cannot start, and keeps the web address closed without a complete login", async () => {
    const { team, home, folder } = app();
    const file = join(home, "web.yaml");
    const busy = createServer().listen(0, "127.0.0.1");
    await new Promise((done) => busy.once("listening", done));
    ends.push(() => new Promise((done) => busy.close(done)));
    const taken = (busy.address() as { port: number }).port;
    writeFileSync(file, stringify({ port: taken }));
    const web = new WebSwitch(team, home, folder, async () => []);
    ends.push(() => web.stop());
    expect(await web.set(true)).toMatchObject({ on: false, problem: expect.stringContaining(String(taken)) });
    writeFileSync(file, stringify({ port: await free(), host: HOST, access: { domain: "team.cloudflareaccess.com" } }));
    expect(await web.set(true)).toMatchObject({ on: true, problem: expect.stringContaining("web address is closed") });
    await web.set(false);
    writeFileSync(file, "a: [");
    expect(await web.set(true)).toMatchObject({ on: false, problem: expect.stringContaining("cannot be read") });
    expect(readFileSync(file, "utf8")).toBe("a: [");
  });
});
