import { describe, expect, it } from "vitest";
import { can } from "./permissions";
import type { Workspace } from "./types";

const workspace = {
  id: "test",
  name: "Test",
  account_type: "Company",
  plan: "LITE",
  mcp_enabled: false,
  product_count: 0,
} satisfies Workspace;
describe("workspace capabilities", () => {
  it("uses server capabilities even when a previously cached role was Boss", () => {
    expect(
      can(
        { ...workspace, role: "boss", permissions: ["products:write"] },
        "products:export",
      ),
    ).toBe(false);
    expect(can({ ...workspace, permissions: [] }, "products:write")).toBe(
      false,
    );
  });
  it("keeps workers on draft editing when only the role is available", () => {
    expect(can({ ...workspace, role: "worker" }, "products:write")).toBe(true);
    for (const action of [
      "products:export",
      "products:trash",
      "products:review",
      "products:import",
      "team:manage",
      "settings:manage",
    ]) {
      expect(can({ ...workspace, role: "worker" }, action)).toBe(false);
    }
  });
  it("lets managers work with products while preserving Boss controls", () => {
    expect(can({ ...workspace, role: "manager" }, "products:export")).toBe(
      true,
    );
    expect(can({ ...workspace, role: "manager" }, "team:manage")).toBe(false);
    expect(can({ ...workspace, role: "manager" }, "settings:manage")).toBe(
      false,
    );
  });
});
