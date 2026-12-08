import { describe, expect, it } from "vitest";
import { defaultModels, mayCall, ownerMentions, replyRequests, ROLES } from "../src/main/roles";

describe("roles", () => {
  it("AC-03 has 16 roles and none named pentest", () => {
    expect(ROLES).toHaveLength(16);
    expect(ROLES).not.toContain("pentest");
  });

  it("gives each role two models by default, luna second for juniors", () => {
    for (const role of ROLES) expect(defaultModels(role)).toHaveLength(2);
    expect(defaultModels("pm")[0]).toEqual({ cli: "opencode", model: "opencode-go/deepseek-v4.1-flash", effort: "" });
    expect(defaultModels("dev")[1]).toEqual({ cli: "codex", model: "gpt-6.2-astra", effort: "medium" });
    expect(defaultModels("junior-dev")[1].model).toBe("gpt-6-luna");
  });

  it("AC-02 lets pm call anyone but devops, seniors only their junior, others nobody", () => {
    expect(mayCall("pm", "dev")).toBe(true);
    expect(mayCall("pm", "devops")).toBe(false);
    expect(mayCall("pm", "pm")).toBe(false);
    expect(mayCall("dev", "junior-dev")).toBe(true);
    expect(mayCall("qa", "junior-qa")).toBe(true);
    expect(mayCall("design", "junior-design")).toBe(true);
    expect(mayCall("dev", "qa")).toBe(false);
    expect(mayCall("po", "dev")).toBe(false);
  });

  it("AC-01 sends a message with no @ to pm, and @role to that role", () => {
    expect(ownerMentions("hello")).toEqual({ roles: ["pm"] });
    expect(ownerMentions("@dev fix it")).toEqual({ roles: ["dev"] });
    expect(ownerMentions("@dev and @qa, look")).toEqual({ roles: ["dev", "qa"] });
    expect(ownerMentions("upgrade @types/node, mail a@dev.test")).toEqual({ roles: ["pm"] });
    expect(ownerMentions("@dvev fix it")).toEqual({ roles: [], unknown: "dvev" });
  });

  it("AC-02 reads only the closing @role: lines of a reply", () => {
    expect(replyRequests("Done.\n\n@dev: build it\nwith tests")).toEqual([{ role: "dev", text: "build it\nwith tests" }]);
    expect(replyRequests("Plan:\n@dev: a\n@qa: b")).toEqual([
      { role: "dev", text: "a" },
      { role: "qa", text: "b" },
    ]);
    expect(replyRequests("Example:\n```\n@dev: no\n```\nDone.")).toEqual([]);
    expect(replyRequests("> @dev: quoted\nDone.")).toEqual([]);
    expect(replyRequests("I could ask @dev: later")).toEqual([]);
  });
});
