// The team tools a role's CLI sees: a small MCP server on stdin and stdout that sends each tool
// call to the app over a local socket. It is started by the CLI, with TEAM_SOCKET and TEAM_TOKEN
// in its environment. Test: test/team-bridge.test.ts
import { connect } from "node:net";
import { EMOJI } from "./reactions";

export const TOOLS = [
  {
    name: "team_react",
    description:
      "Put an emoji on the message you were just sent, as in Slack. Use `eyes` to say you saw it and it is not your task, and then reply with only `not related`.",
    inputSchema: { type: "object", properties: { emoji: { type: "string", enum: EMOJI } }, required: ["emoji"] },
  },
  {
    name: "team_ask",
    description:
      "Ask another role of your team a question you cannot settle yourself. The app opens a topic and brings you each answer as your next message. " +
      "After calling it, end your turn and say you are waiting. Ask one topic at a time. Quote the line that is the problem as file#section.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: "The role to ask, for example qa" },
        question: { type: "string", description: "The question, with why it matters and your two options" },
        refs: { type: "array", items: { type: "string" }, description: "file#section references" },
      },
      required: ["to", "question"],
    },
  },
  {
    name: "team_done",
    description: "Say the topic you opened is finished. Call it when you have what you need. The app then asks the other role for the outcome.",
    inputSchema: { type: "object", properties: { topic: { type: "number" } }, required: ["topic"] },
  },
  {
    name: "team_outcome",
    description:
      "Only when the app says a topic is finished: write the outcome note. Give the decision, a one-line reason, the file#section the target role must write, follow-ups, assumptions, and earlier topic numbers this replaces.",
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "number" },
        status: { type: "string", enum: ["decided", "rejected", "needs-user"] },
        decision: { type: "string" },
        reason: { type: "string" },
        changes: { type: "string" },
        follow_up: { type: "string" },
        assumptions: { type: "string" },
        overturns: { type: "array", items: { type: "number" } },
      },
      required: ["topic", "status", "decision", "reason"],
    },
  },
];

export type Forward = (tool: string, args: unknown) => Promise<{ text?: string; error?: string }>;

/** What to answer to one JSON-RPC line; undefined for a notification. Test: test/team-bridge.test.ts */
export async function handle(line: string, forward: Forward): Promise<object | undefined> {
  let message: { id?: number | string; method?: string; params?: any };
  try {
    message = JSON.parse(line);
  } catch {
    return { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } };
  }
  if (message.id === undefined || message.id === null) return undefined;
  const reply = (result: object) => ({ jsonrpc: "2.0", id: message.id, result });
  switch (message.method) {
    case "initialize":
      return reply({
        protocolVersion: message.params?.protocolVersion ?? "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "team", version: "1" },
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS });
    case "tools/call": {
      const name = String(message.params?.name ?? "");
      if (!TOOLS.some((t) => t.name === name)) return { jsonrpc: "2.0", id: message.id, error: { code: -32602, message: `Unknown tool ${name}` } };
      const answer = await forward(name, message.params?.arguments ?? {});
      return reply({ content: [{ type: "text", text: answer.error ?? answer.text ?? "" }], ...(answer.error ? { isError: true } : {}) });
    }
    default:
      return { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } };
  }
}

/** One call to the app over the socket. Test: test/team-bridge.test.ts */
export function viaSocket(socket: string, token: string): Forward {
  return (tool, args) =>
    new Promise((resolve) => {
      const connection = connect(socket);
      let data = "";
      connection.setEncoding("utf8");
      connection.on("connect", () => connection.write(`${JSON.stringify({ token, tool, args })}\n`));
      connection.on("data", (chunk: string) => {
        data += chunk;
        const end = data.indexOf("\n");
        if (end < 0) return;
        connection.end();
        try {
          resolve(JSON.parse(data.slice(0, end)));
        } catch {
          resolve({ error: "The app sent an answer that cannot be read." });
        }
      });
      connection.on("error", () => resolve({ error: "The app is not reachable, so the team tools do not work now." }));
      connection.on("close", () => resolve({ error: "The app closed the connection." }));
    });
}

if (require.main === module) {
  const socket = process.env.TEAM_SOCKET ?? "";
  const token = process.env.TEAM_TOKEN ?? "";
  const forward = viaSocket(socket, token);
  let rest = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop()!;
    for (const line of lines.filter((l) => l.trim())) {
      void handle(line, forward).then((answer) => answer && process.stdout.write(`${JSON.stringify(answer)}\n`));
    }
  });
}
