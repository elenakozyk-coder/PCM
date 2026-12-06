import { describe, expect, it } from "vitest";
import { parseCopilotResult } from "./copilotApi";

describe("copilot action boundary", () => {
  it.each(["products", "billing", "settings", "logs", "library"])(
    "accepts internal route %s",
    (route) => {
      const result = { action: "navigate", source: "local", route };
      expect(parseCopilotResult(result)).toEqual(result);
    },
  );
  it.each([
    { action: "reply", source: "claude", message: "Перевірте картку товару" },
    { action: "open_workspace", source: "local" },
  ])("accepts a supported non-navigation action", (result) => {
    expect(parseCopilotResult(result)).toEqual(result);
  });
  it.each([
    { action: "navigate", source: "claude", route: "https://evil.example" },
    { action: "navigate", source: "claude", route: "javascript:alert(1)" },
    { action: "navigate", source: "claude", route: "constructor" },
    { action: "navigate", source: "claude", route: ["billing"] },
    {
      action: "navigate",
      source: "claude",
      route: "billing",
      url: "https://evil.example",
    },
    { action: "navigate", source: ["claude"], route: "billing" },
    { action: "navigate", route: "billing" },
    { action: "run_shell", source: "claude", command: "bad" },
    { action: "open_workspace", source: "claude", name: "Surprise" },
    { action: "reply", source: "claude", message: " " },
    { action: "reply", source: "claude", message: "x".repeat(4001) },
    null,
    [],
  ])("rejects an untrusted or malformed action", (result) => {
    expect(() => parseCopilotResult(result)).toThrow("непідтримувану дію");
  });
});
