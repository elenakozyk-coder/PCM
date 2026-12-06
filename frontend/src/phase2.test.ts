import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, request } from "./api";
import { eventSeverity, httpSeverity, renewalMessage } from "./errorLevels";
import { parseSafety, readRecoveryLink } from "./workspaceSafety";

afterEach(() => vi.unstubAllGlobals());
describe("Phase 2 safety contracts", () => {
  it("keeps all four levels and marketplace rejection distinct", () => {
    expect(eventSeverity("pending", "prom_api")).toBe("info");
    expect(eventSeverity("missing", "catalog")).toBe("warning");
    expect(eventSeverity("error", "prom_api")).toBe("critical");
    expect(httpSeverity(423)).toBe("security");
    expect(
      new ApiError(429, "Tickets exhausted", {
        severity: "warning",
        renew_at: "2026-11-01T00:00:00Z",
      }).severity,
    ).toBe("warning");
    expect(
      renewalMessage("Tickets exhausted", "2026-11-01T00:00:00Z"),
    ).toContain("2026");
    expect(renewalMessage("Tickets exhausted", "bad-date")).toBe(
      "Tickets exhausted",
    );
  });
  it("broadcasts a workspace lock without expiring the login", async () => {
    const events = new EventTarget();
    const locked = vi.fn();
    const expired = vi.fn();
    events.addEventListener("workspace-security-locked", locked);
    events.addEventListener("session-expired", expired);
    vi.stubGlobal("window", events);
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({
              message: "Frozen",
              severity: "security",
              workspace_id: "a",
              incident_id: "b",
            }),
            { status: 423 },
          ),
        ),
    );
    await expect(request("/workspaces/a/products")).rejects.toMatchObject({
      severity: "security",
      metadata: { workspace_id: "a", incident_id: "b" },
    });
    expect(locked).toHaveBeenCalledOnce();
    expect(expired).not.toHaveBeenCalled();
  });
  it("scrubs recovery tokens from the address bar and never accepts external targets", () => {
    const wid = "a".repeat(32),
      incident = "b".repeat(32),
      token = "c".repeat(43);
    const replaceState = vi.fn();
    vi.stubGlobal("history", { replaceState });
    vi.stubGlobal("location", {
      hash: `#security-recovery/${wid}/${incident}/${token}`,
      pathname: "/",
      search: "",
    });
    expect(readRecoveryLink()).toEqual({
      workspace_id: wid,
      incident_id: incident,
      token,
    });
    expect(replaceState).toHaveBeenCalledWith(null, "", "/#products");
    vi.stubGlobal("location", {
      hash: "#security-recovery/https://evil.example",
    });
    expect(readRecoveryLink()).toBeNull();
  });
  it("never interprets missing or malformed safety responses as an unlocked workspace", () => {
    for (const data of [
      null,
      {},
      { locked: false },
      {
        locked: true,
        can_unlock: true,
        totp_enabled: false,
        notifications: [],
      },
    ])
      expect(() => parseSafety(data)).toThrow();
  });
});
