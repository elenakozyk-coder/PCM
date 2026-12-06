import { describe, expect, it } from "vitest";
import { parseAuthSession } from "./authSession";

const identity = {
  user: { id: "owner", name: "Owner", is_guest: false, onboarded: false },
  workspaces: [{ id: "workspace", name: "My space" }],
};
describe("session response validation", () => {
  it("accepts a cookie-restored identity and requires a JWT for password sign-in", () => {
    expect(parseAuthSession(identity)).toEqual(identity);
    expect(() => parseAuthSession(identity, true)).toThrow();
    expect(
      parseAuthSession({ ...identity, access_token: "signed-token" }, true)
        .access_token,
    ).toBe("signed-token");
  });
  it.each([
    null,
    {},
    { ...identity, user: null },
    { ...identity, workspaces: {} },
    { ...identity, workspaces: [null] },
    { ...identity, access_token: 7 },
  ])("rejects a malformed response without establishing a session", (input) => {
    expect(() => parseAuthSession(input)).toThrow();
  });
  it("reports a missing workspace as an actionable error", () => {
    expect(() => parseAuthSession({ ...identity, workspaces: [] })).toThrow(
      "немає доступного робочого простору",
    );
  });
});
