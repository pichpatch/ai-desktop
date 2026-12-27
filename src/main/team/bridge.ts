// The local socket the team tools talk to. Each run of a role gets its own token, which says who
// is calling (a role's main session, or a topic's fork); a call with any other token is refused.
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, unlinkSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface CallContext {
  role: string;
  kind: "main" | "fork";
  /** The topic a fork belongs to. */
  topic?: number;
}

export type Handler = (tool: string, args: any) => Promise<string>;

const LINE_MAX = 1_000_000;
// Windows has named pipes instead of socket files: nothing on the disk to protect or remove.
const WINDOWS = process.platform === "win32";

export class TeamBridge {
  private server: Server | undefined;
  private tokens = new Map<string, { context: CallContext; handler: Handler }>();
  path = "";

  /** Starts listening on a private socket. Side effect: creates the socket file, for you only. Test: test/team-bridge.test.ts */
  listen(): Promise<string> {
    const name = `aid-${randomBytes(6).toString("hex")}`;
    this.path = WINDOWS ? `\\\\.\\pipe\\${name}` : join(tmpdir(), `${name}.sock`);
    return new Promise((resolve, reject) => {
      const server = createServer((connection) => {
        let data = "";
        connection.setEncoding("utf8");
        connection.on("error", () => {});
        connection.on("data", (chunk: string) => {
          data += chunk;
          if (data.length > LINE_MAX) return connection.destroy();
          const end = data.indexOf("\n");
          if (end < 0) return;
          void this.answer(data.slice(0, end)).then((out) => connection.end(`${JSON.stringify(out)}\n`));
          data = "";
        });
      });
      server.once("error", reject);
      server.listen(this.path, () => {
        // Closed again before it listened (a quick quit): there is no socket to protect.
        try {
          if (!WINDOWS) chmodSync(this.path, 0o600);
        } catch (error) {
          server.close();
          return reject(error);
        }
        this.server = server;
        resolve(this.path);
      });
    });
  }

  /** The token a run is started with, and what answers its calls. Test: test/team-bridge.test.ts */
  register(context: CallContext, handler: Handler): string {
    const token = randomBytes(16).toString("hex");
    this.tokens.set(token, { context, handler });
    return token;
  }

  /** The run ended; its token stops working. Test: test/team-bridge.test.ts */
  release(token: string): void {
    this.tokens.delete(token);
  }

  /** One call. Never throws. Test: test/team-bridge.test.ts */
  private async answer(line: string): Promise<{ text?: string; error?: string }> {
    let call: { token?: string; tool?: string; args?: unknown };
    try {
      call = JSON.parse(line);
    } catch {
      return { error: "Bad request." };
    }
    const entry = typeof call.token === "string" ? this.tokens.get(call.token) : undefined;
    if (!entry || typeof call.tool !== "string") return { error: "This run may not use the team tools." };
    try {
      return { text: await entry.handler(call.tool, call.args ?? {}) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Side effect: removes the socket file. Test: test/team-bridge.test.ts */
  close(): void {
    this.server?.close();
    this.server = undefined;
    if (!WINDOWS && this.path && existsSync(this.path)) unlinkSync(this.path);
    this.tokens.clear();
  }
}
