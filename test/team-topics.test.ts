import { describe, expect, it } from "vitest";
import { MAX_EXCHANGES, noteText, type Outcome, type Topic, type TopicHost, Topics } from "../src/main/team/topics";

const decided = (over: Partial<Outcome> = {}): Outcome => ({
  status: "decided",
  decision: "use Button / Primary",
  reason: "it fits",
  changes: "docs/ui.md#buttons",
  follow_up: "none",
  assumptions: "none",
  overturns: [],
  ...over,
});

function setup(script: { fork?: (n: number, msg: string) => any; main?: (role: string, msg: string, n: number) => any } = {}) {
  const calls: string[] = [];
  const alerts: string[] = [];
  const saved: Topic[][] = [];
  let forkTurns = 0;
  let mainTurns = 0;
  let ended = 0;
  let clock = 1000;
  const host: TopicHost = {
    fork: async (topic, message) => {
      calls.push(`fork ${topic.to}: ${message.split("\n")[0]}`);
      const n = ++forkTurns;
      const out = script.fork?.(n, message);
      if (out) return out;
      return message.includes("team_outcome") ? { outcome: decided() } : { reply: `answer ${forkTurns}` };
    },
    main: async (role, message) => {
      calls.push(`main ${role}: ${message.split("\n")[0]}`);
      const n = ++mainTurns;
      const out = script.main?.(role, message, n);
      if (out) return out;
      return { reply: "ok", done: mainTurns >= 1 };
    },
    endFork: () => void ended++,
    alert: (t) => void alerts.push(t),
    now: () => clock++,
    save: (topics) => void saved.push(topics.map((t) => ({ ...t }))),
  };
  return { host, calls, alerts, saved, ended: () => ended };
}

describe("topics", () => {
  it("runs nothing for a topic the sweep closed while it waited its turn", async () => {
    const { host, calls } = setup();
    const topics = new Topics(host);
    const topic = topics.ask("dev", "qa", "q");
    topic.status = "timeout";
    await topics.settled();
    expect(calls).toEqual([]);
  });

  it("relays a question to the fork, then to the requester, until the requester says done", async () => {
    const { host, calls, ended } = setup({ main: (_r, _m, n) => (n === 1 ? { reply: "and the state?" } : n === 2 ? { reply: "thanks", done: true } : undefined) });
    const topics = new Topics(host);
    const topic = topics.ask("dev", "design-lead", "Which button?", ["docs/ui.md#buttons"]);
    await topics.settled();
    expect(calls).toEqual([
      "fork design-lead: [dev] Which button?",
      "main dev: [design-lead] answer 1",
      "fork design-lead: [dev] and the state?",
      "main dev: [design-lead] answer 2",
      "fork design-lead: [dev] This topic is finished. Call team_outcome now with the decision.",
      "main design-lead: [app] Outcome of topic 1 between dev and design-lead: decided",
      "main dev: [design-lead] Outcome of topic 1 between dev and design-lead: decided",
    ]);
    expect(topic.status).toBe("decided");
    expect(topic.exchanges).toBe(2);
    expect(ended()).toBe(1);
    expect(topic.log.map((l) => l.from)).toEqual(["dev", "design-lead", "dev", "design-lead", "dev", "design-lead", "dev", "app"]);
  });

  it("sends the refs with the question", async () => {
    const seen: string[] = [];
    const { host } = setup({ fork: (_n, m) => (seen.push(m), undefined) });
    const topics = new Topics(host);
    topics.ask("dev", "design-lead", "Which?", ["a.md#x", "b.md#y"]);
    await topics.settled();
    expect(seen[0]).toContain("Refs: a.md#x, b.md#y");
  });

  it("stops after five exchanges, alerts you, and sends your decision to both roles", async () => {
    const { host, calls, alerts, ended } = setup({ main: () => ({ reply: "still unsure" }) });
    const topics = new Topics(host);
    const topic = topics.ask("dev", "tech-lead", "Which approach?");
    await topics.settled();
    expect(topic.status).toBe("needs-user");
    expect(topic.exchanges).toBe(MAX_EXCHANGES);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain("Please decide");
    // The fork ends at once, so it does not hold back compaction while you think.
    expect(ended()).toBe(1);
    calls.length = 0;
    await topics.decide(topic.id, "use the queue");
    expect(calls).toEqual(["main tech-lead: [user] Decision on topic 1: use the queue", "main dev: [user] Decision on topic 1: use the queue"]);
    expect(topic.status).toBe("decided");
    expect(topic.outcome?.decision).toBe("use the queue");
    expect(ended()).toBe(1);
  });

  it("refuses to decide a topic that is not waiting", async () => {
    const { host } = setup();
    const topics = new Topics(host);
    const topic = topics.ask("dev", "design-lead", "q");
    await topics.settled();
    await expect(topics.decide(topic.id, "x")).rejects.toThrow("not waiting");
  });

  it("fails and alerts when the fork errors, and deletes the fork", async () => {
    const { host, alerts, ended } = setup({ fork: () => ({ error: "limit reached" }) });
    const topics = new Topics(host);
    const topic = topics.ask("dev", "design-lead", "q");
    await topics.settled();
    expect(topic.status).toBe("failed");
    expect(topic.why).toBe("limit reached");
    expect(alerts[0]).toContain("limit reached");
    expect(ended()).toBe(1);
  });

  it("asks you when the fork writes no outcome note", async () => {
    const { host, alerts } = setup({ fork: (_n, m) => (m.includes("team_outcome") ? { reply: "no tool call" } : undefined) });
    const topics = new Topics(host);
    const topic = topics.ask("dev", "design-lead", "q");
    await topics.settled();
    expect(topic.status).toBe("needs-user");
    expect(alerts.some((a) => a.includes("needs you"))).toBe(true);
  });

  it("runs topics one after another, so decisions do not cross", async () => {
    const order: string[] = [];
    const { host } = setup({
      fork: (_n, m) => {
        order.push(m.split("\n")[0]);
        return undefined;
      },
    });
    const topics = new Topics(host);
    topics.ask("dev", "design-lead", "first");
    topics.ask("qa", "design-lead", "second");
    await topics.settled();
    expect(order.filter((o) => !o.includes("finished"))).toEqual(["[dev] first", "[qa] second"]);
  });

  it("tells the fork what was decided meanwhile, and tells an overturned requester", async () => {
    const closes: string[] = [];
    const { host, calls } = setup({
      fork: (_n, m) => {
        if (!m.includes("team_outcome")) return undefined;
        closes.push(m);
        return { outcome: decided({ overturns: closes.length === 2 ? [1] : [] }) };
      },
    });
    const topics = new Topics(host);
    topics.ask("dev", "design-lead", "first");
    topics.ask("qa", "design-lead", "second");
    await topics.settled();
    expect(closes[0]).not.toContain("decided while");
    expect(closes[1]).toContain("topic 1: use Button / Primary");
    expect(calls.some((c) => c.startsWith("main dev: [design-lead] An earlier decision changed."))).toBe(true);
  });

  it("checks who may ask whom", () => {
    const topics = new Topics(setup().host);
    expect(topics.mayAsk("dev", "design-lead")).toBe("");
    expect(topics.mayAsk("dev", "dev")).toContain("itself");
    expect(topics.mayAsk("dev", "devops")).toContain("owner");
    expect(topics.mayAsk("dev", "nobody")).toContain("no role");
    expect(topics.mayAsk("dev", "pm")).not.toBe("");
  });

  it("closes a topic with no message for 55 minutes, never silently", () => {
    let now = 0;
    const alerts: string[] = [];
    const host: TopicHost = { fork: () => new Promise(() => {}), main: async () => ({}), endFork: () => {}, alert: (t) => void alerts.push(t), now: () => now, save: () => {} };
    const topics = new Topics(host);
    const topic = topics.ask("dev", "design-lead", "q");
    now = 54 * 60_000;
    topics.sweep();
    expect(topic.status).toBe("open");
    now = 56 * 60_000;
    topics.sweep();
    expect(topic.status).toBe("timeout");
    expect(alerts[0]).toContain("55 minutes");
  });

  it("marks a topic that was running at a quit as failed, and numbers on", () => {
    const old: Topic = { id: 4, from: "dev", to: "qa", question: "q", refs: [], status: "open", exchanges: 1, startedAt: 0, lastAt: 0, log: [] };
    const topics = new Topics(setup().host, [old]);
    expect(topics.get(4)?.status).toBe("failed");
    expect(topics.ask("dev", "qa", "again").id).toBe(5);
  });

  it("lists open topics of a role and unconfirmed assumptions", async () => {
    const { host } = setup({ fork: (_n, m) => (m.includes("team_outcome") ? { outcome: decided({ assumptions: "tech-lead confirms the cache" }) } : undefined) });
    const topics = new Topics(host);
    topics.ask("dev", "design-lead", "q");
    expect(topics.openFor("dev")).toHaveLength(1);
    await topics.settled();
    expect(topics.openFor("dev")).toHaveLength(0);
    expect(topics.assumptions()).toEqual([{ topic: 1, text: "tech-lead confirms the cache" }]);
  });

  it("writes the note in a fixed shape", () => {
    const text = noteText({ id: 3, from: "dev", to: "qa" } as Topic, decided());
    expect(text.split("\n")[0]).toBe("Outcome of topic 3 between dev and qa: decided");
    expect(text).toContain("changes: docs/ui.md#buttons");
  });
});
