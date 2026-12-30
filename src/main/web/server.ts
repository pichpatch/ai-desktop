// The team in a browser. It listens on this computer only; the web address reaches it through a
// Cloudflare tunnel. Every request is checked here again, whatever Cloudflare did (docs/tech/web.md).
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import type { TeamApp } from "../team/app";
import type { Viewer } from "../team/viewer";
import { OWNER_CALLS } from "./calls";

const BODY_MAX = 256_000;
const VIEWERS_MAX = 50;
/** A phone that was asleep this long finds its chat still open. */
const AWAY_MAX = 12 * 3_600_000;
/** A page that does not read what it is sent gets no more replies in progress, and is then cut off. */
const BEHIND_MAX = 1_000_000;
/** One page needs one connection for its news; a copied browser tab has the same number. */
const STREAMS_MAX = 4;
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };

const HEADERS = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cache-Control": "no-store",
};

/** A request that is refused, with what the page is told. */
class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface Doors {
  /** The port on this computer; 0 takes a free one. */
  port: number;
  /** The web address, `ai.example.com`, and who it lets in. Both or neither. */
  web?: { host: string; access: { check(token: unknown): Promise<number | undefined> } };
}

interface Page {
  viewer: Viewer;
  streams: Set<ServerResponse>;
  seen: number;
}

export class WebServer {
  private readonly server: Server;
  private readonly files: Map<string, { type: string; body: Buffer | string }>;
  private readonly pages = new Map<string, Page>();
  /** Opens the page on this computer: only somebody who got the link from the app has it. New at each start. */
  private readonly key = randomBytes(32).toString("base64url");
  private port = 0;
  private readonly beat: NodeJS.Timeout;

  /** `folder` holds the built page. Side effect: reads it. */
  constructor(
    private readonly team: TeamApp,
    folder: string,
    private readonly status: () => Promise<CliStatus[]>,
    private readonly doors: Doors,
  ) {
    this.files = pageFiles(folder);
    this.server = createServer((request, response) => void this.answer(request, response));
    // Cloudflare ends a connection that is silent for 100 seconds.
    this.beat = setInterval(() => this.tick(), 25_000);
    this.beat.unref();
  }

  /** Side effect: listens on 127.0.0.1. Rejects when the port is taken. Test: test/web-server.test.ts */
  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.doors.port, "127.0.0.1", () => {
        this.server.off("error", reject);
        this.port = (this.server.address() as { port: number }).port;
        resolve();
      });
    });
  }

  /**
   * The address on this computer, without the key. Never `localhost`: that name can also lead to ::1,
   * where another program could wait on the same port and be given the key.
   */
  get address(): string {
    return `http://127.0.0.1:${this.port}/`;
  }

  /** The address that opens the page. The part after # is not sent over the network or kept in a log. */
  get link(): string {
    return `${this.address}#key=${this.key}`;
  }

  /** Whether somebody has the page open now. */
  get watched(): boolean {
    return [...this.pages.values()].some((page) => page.streams.size);
  }

  /** Ends every page's connection. What the roles are doing goes on. Side effect: stops listening. */
  stop(): Promise<void> {
    clearInterval(this.beat);
    for (const page of this.pages.values()) this.team.leave(page.viewer);
    this.pages.clear();
    return new Promise((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }

  /** Tells every page to read the team again. */
  changed(): void {
    this.tell("changed");
  }

  /** Tells every page that a role run ended. */
  ran(): void {
    this.tell("ran");
  }

  /** Sends each page the replies in progress of the feature it has open. */
  live(): void {
    for (const page of this.pages.values()) {
      if (!page.streams.size) continue;
      let text: string;
      try {
        text = line({ type: "live", runs: this.team.live(page.viewer) });
      } catch {
        // Its project or feature was deleted on disk. This runs in a timer: nobody would catch it.
        continue;
      }
      for (const stream of page.streams) if (stream.writableLength < BEHIND_MAX) stream.write(text);
    }
  }

  private tell(type: string): void {
    for (const page of this.pages.values()) for (const stream of page.streams) this.push(page, stream, line({ type }));
  }

  private push(page: Page, stream: ServerResponse, text: string): void {
    if (stream.writableLength < BEHIND_MAX) stream.write(text);
    else this.cut(page, stream);
  }

  /** Ends one connection. It is off the list first: a write after the end would be an error nobody catches. */
  private cut(page: Page, stream: ServerResponse): void {
    page.streams.delete(stream);
    if (stream.writableLength) stream.destroy();
    else stream.end();
  }

  /** Keeps connections open and forgets pages that are long gone. */
  private tick(): void {
    const now = Date.now();
    for (const [id, page] of this.pages) {
      for (const stream of page.streams) this.push(page, stream, ": still here\n\n");
      if (page.streams.size) page.seen = now;
      else if (now - page.seen > AWAY_MAX) this.forget(id);
    }
  }

  private forget(id: string): void {
    const page = this.pages.get(id);
    if (page) this.team.leave(page.viewer);
    this.pages.delete(id);
  }

  private async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    for (const [name, value] of Object.entries(HEADERS)) response.setHeader(name, value);
    try {
      const path = (request.url ?? "/").split("?")[0];
      const until = await this.allow(request, path);
      if (request.method === "GET") return this.file(path, response);
      const page = this.page(request);
      if (path === "/events") return this.stream(page, until, response);
      const result = await this.call(path, page.viewer, await body(request));
      send(response, 200, { result });
    } catch (error) {
      if (response.headersSent) return void response.destroy();
      const refused = error instanceof Refused;
      // The rest of a refused request is not read.
      if (refused && !request.complete) response.setHeader("Connection", "close");
      send(response, refused ? error.status : 400, { error: error instanceof Error ? error.message : String(error) });
    }
  }

  /**
   * Whether this request may be answered at all, and until when; throws when not. The page's own
   * files hold nothing private, so on this computer they are given without the key.
   */
  private async allow(request: IncomingMessage, path: string): Promise<number> {
    const { host } = request.headers;
    const here = host === `127.0.0.1:${this.port}`;
    const web = this.doors.web;
    // Another name for this computer is how a strange website would try to read the answers.
    if (!here && (!web || host !== web.host)) throw new Refused(421, "Not an address of this app.");
    if (request.method !== "GET" && request.method !== "POST") throw new Refused(405, "Not possible.");
    // Only our own page may ask for something. A browser always says which page is asking.
    if (request.method === "POST" && request.headers.origin !== `${here ? "http" : "https"}://${host}`) throw new Refused(403, "Asked by another page.");
    if (here) {
      if (request.method === "GET" && this.files.has(path)) return Infinity;
      if (!same(request.headers["x-key"], this.key)) throw new Refused(401, "Open this page from AI Desktop: Settings, Web access, Open in browser.");
      return Infinity;
    }
    const until = await web!.access.check(request.headers["cf-access-jwt-assertion"]);
    if (until === undefined) throw new Refused(401, "Sign in again.");
    return until;
  }

  private file(path: string, response: ServerResponse): void {
    const file = this.files.get(path);
    if (!file) throw new Refused(404, "Not found.");
    response.writeHead(200, { "Content-Type": file.type });
    response.end(file.body);
  }

  /** The viewer of the page that asks. A page makes its own number, so a phone that slept finds its chat again. */
  private page(request: IncomingMessage): Page {
    const id = request.headers["x-page"];
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) throw new Refused(400, "The page does not say which it is.");
    let page = this.pages.get(id);
    if (!page) {
      if (this.pages.size >= VIEWERS_MAX) {
        const [oldest] = [...this.pages].filter(([, p]) => !p.streams.size).sort(([, a], [, b]) => a.seen - b.seen);
        if (!oldest) throw new Refused(429, "Too many pages are open.");
        this.forget(oldest[0]);
      }
      page = { viewer: this.team.join(), streams: new Set(), seen: 0 };
      this.pages.set(id, page);
    }
    page.seen = Date.now();
    return page;
  }

  /** Runs one function of the list. */
  private async call(path: string, me: Viewer, args: unknown): Promise<unknown> {
    if (!Array.isArray(args)) throw new Refused(400, "Not a list.");
    if (path === "/call/status") return this.status();
    const run = path.startsWith("/call/") ? OWNER_CALLS.get(path.slice(6)) : undefined;
    if (!run) throw new Refused(403, "Do this in AI Desktop on the computer.");
    return run(this.team, me, args);
  }

  /** Keeps the connection and sends what changes, until the login ends. */
  private stream(page: Page, until: number, response: ServerResponse): void {
    // It hung up while its login was checked: its end was already told, and would not be told again.
    if (response.destroyed || !response.socket || response.socket.destroyed) return;
    response.on("error", () => {});
    // This type also tells Cloudflare to pass each line on at once.
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write(line({ type: "changed" }));
    page.streams.add(response);
    for (const old of [...page.streams].slice(0, -STREAMS_MAX)) this.cut(page, old);
    // A timer cannot wait longer than 24 days.
    const end = until === Infinity ? undefined : setTimeout(() => this.cut(page, response), Math.min(until - Date.now(), 2 ** 31 - 1));
    response.on("close", () => {
      clearTimeout(end);
      page.streams.delete(response);
      page.seen = Date.now();
    });
  }
}

const line = (event: object): string => `data: ${JSON.stringify(event)}\n\n`;

/** Compares a key without telling by the time it takes how much of it was right. */
function same(given: unknown, key: string): boolean {
  const a = Buffer.from(typeof given === "string" ? given : "");
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}

function send(response: ServerResponse, status: number, value: object): void {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(value));
}

/** The JSON a page sent. */
async function body(request: IncomingMessage): Promise<unknown> {
  if (request.headers["content-type"] !== "application/json") throw new Refused(415, "Not JSON.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > BODY_MAX) throw new Refused(413, "Too long.");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Refused(400, "Not JSON.");
  }
}

/** The page and its files, read once: an address can only name one of these. Side effect: reads files. */
function pageFiles(folder: string): Map<string, { type: string; body: Buffer | string }> {
  const files = new Map<string, { type: string; body: Buffer | string }>();
  for (const part of ["", "vendor/"]) {
    for (const name of readdirSync(join(folder, part))) {
      const type = TYPES[extname(name)];
      if (type) files.set(`/${part}${name}`, { type, body: readFileSync(join(folder, part, name)) });
    }
  }
  // The window's page forbids every connection. Here the header above decides, and web.js comes
  // first: it gives the page the functions the window gets from its preload script.
  const page = String(files.get("/index.html")!.body)
    .replace(/<meta\s+http-equiv="Content-Security-Policy"[^>]*>/, '<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content" />\n    <link rel="icon" href="data:," />')
    .replace("<script ", '<script src="web.js"></script>\n    <script ');
  files.set("/index.html", { type: TYPES[".html"], body: page });
  files.set("/", files.get("/index.html")!);
  return files;
}
