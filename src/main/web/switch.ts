// The Settings switch: whether the team can be opened in a browser. Off until you turn it on.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import type { TeamApp } from "../team/app";
import { Access, validAccess } from "./access";
import { type Doors, WebServer } from "./server";

const PORT = 4780;

export class WebSwitch {
  private server?: WebServer;
  private problem = "";
  /** One change at a time. */
  private busy: Promise<unknown> = Promise.resolve();
  private readonly file: string;

  constructor(
    private readonly team: TeamApp,
    home: string,
    private readonly folder: string,
    private readonly status: () => Promise<CliStatus[]>,
  ) {
    this.file = join(home, "web.yaml");
  }

  /** What Settings shows; never the key. */
  view(): WebView {
    return { on: !!this.server, address: this.server?.address ?? "", problem: this.problem };
  }

  /** The address that opens the page, "" while it is off. */
  get link(): string {
    return this.server?.link ?? "";
  }

  get watched(): boolean {
    return !!this.server?.watched;
  }

  changed(): void {
    this.server?.changed();
  }

  ran(): void {
    this.server?.ran();
  }

  live(): void {
    this.server?.live();
  }

  /** Turns it on again after a restart, when you left it on. Side effect: may start the server. Test: test/web-server.test.ts */
  async resume(): Promise<void> {
    if (this.read()?.on === true) await this.start();
  }

  /** The switch, remembered for the next start. Side effects: writes web.yaml, starts or stops the server. Test: test/web-server.test.ts */
  set(on: boolean): Promise<WebView> {
    const done = this.busy.then(async () => {
      if (on) await this.start();
      else await this.stop();
      // One that could not start is not tried again at every start.
      const saved = this.read();
      if (saved) this.write({ ...saved, on: !!this.server });
      return this.view();
    });
    this.busy = done.catch(() => {});
    return done;
  }

  /** Side effect: ends every page's connection. */
  async stop(): Promise<void> {
    const { server } = this;
    this.server = undefined;
    this.problem = "";
    await server?.stop();
  }

  private async start(): Promise<void> {
    if (this.server) return;
    const saved = this.read();
    if (!saved) return void (this.problem = `${this.file} cannot be read. Correct it or delete it.`);
    const doors: Doors = { port: Number.isInteger(saved.port) && saved.port > 1023 && saved.port < 65536 ? saved.port : PORT };
    this.problem = "";
    if (saved.host !== undefined) {
      // The web address opens only with a complete login; this computer's address works all the same.
      if (typeof saved.host === "string" && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(saved.host) && validAccess(saved.access)) {
        doors.web = { host: saved.host, access: new Access(saved.access) };
      } else this.problem = "The web address is closed: its host or Cloudflare Access settings in web.yaml are not complete.";
    }
    try {
      const server = new WebServer(this.team, this.folder, this.status, doors);
      await server.start();
      this.server = server;
    } catch (error) {
      const taken = (error as NodeJS.ErrnoException).code === "EADDRINUSE";
      this.problem = taken ? `Another program uses port ${doors.port}. Put a different \`port:\` in ${this.file}.` : error instanceof Error ? error.message : String(error);
    }
  }

  /** What web.yaml says; undefined when it is damaged, and then it is not written over. */
  private read(): Record<string, any> | undefined {
    if (!existsSync(this.file)) return {};
    try {
      const saved = parse(readFileSync(this.file, "utf8")) ?? {};
      return typeof saved === "object" ? saved : undefined;
    } catch {
      return undefined;
    }
  }

  private write(value: object): void {
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, stringify(value), { mode: 0o600 });
    renameSync(temporary, this.file);
  }
}
