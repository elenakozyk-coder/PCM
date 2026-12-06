import { describe, expect, it } from "vitest";
import { canSimulate } from "./roleSimulator";

describe("role playground hierarchy", () => {
  it("limits admins to blocking ordinary users", () => {
    expect(canSimulate("admin", "user", "ban")).toBe(true);
    expect(canSimulate("admin", "user", "delete")).toBe(false);
    expect(canSimulate("admin", "user", "role", "admin")).toBe(false);
    expect(canSimulate("admin", "admin", "ban")).toBe(false);
  });
  it("prevents self-promotion and managing peers or superiors", () => {
    expect(canSimulate("moderator", "admin", "delete")).toBe(true);
    expect(canSimulate("moderator", "user", "role", "admin")).toBe(true);
    expect(canSimulate("moderator", "user", "role", "deputy")).toBe(false);
    expect(canSimulate("moderator", "moderator", "ban")).toBe(false);
    expect(canSimulate("deputy", "moderator", "delete")).toBe(true);
    expect(canSimulate("deputy", "owner", "ban")).toBe(false);
    expect(canSimulate("owner", "deputy", "delete")).toBe(true);
    expect(canSimulate("owner", "user", "role", "deputy")).toBe(true);
    expect(canSimulate("owner", "owner", "delete")).toBe(false);
  });
});
