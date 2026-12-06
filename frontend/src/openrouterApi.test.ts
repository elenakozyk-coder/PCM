import { afterEach, describe, expect, it, vi } from "vitest";
import {
  deleteOpenRouterKey,
  getOpenRouterStatus,
  saveOpenRouterConfig,
  testOpenRouterKey,
} from "./openrouterApi";

describe("OpenRouter API client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("loads OpenRouter status for workspace", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          configured: true,
          verified: false,
          source: "workspace",
          model: "openrouter/free",
          default_model: "openrouter/free",
          free_only: true,
          can_manage: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const status = await getOpenRouterStatus("ws123");
    expect(status.configured).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/workspaces/ws123/integrations/openrouter",
      expect.objectContaining({ credentials: "include" }),
    );
  });

  it("trims and sends token and model when saving", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          configured: true,
          verified: false,
          source: "workspace",
          model: "google/gemini-2.5-flash",
          default_model: "openrouter/free",
          free_only: true,
          can_manage: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await saveOpenRouterConfig("ws123", {
      token: "  sk-or-v1-abc  ",
      model: "google/gemini-2.5-flash",
    });

    const [, init] = fetchMock.mock.calls[0];
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body)).toEqual({
      token: "sk-or-v1-abc",
      model: "google/gemini-2.5-flash",
    });
  });

  it("tests and deletes OpenRouter key via expected endpoints", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            verified: true,
            inference_verified: false,
            message: "OK",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            configured: false,
            verified: false,
            source: "none",
            model: "openrouter/free",
            default_model: "openrouter/free",
            free_only: true,
            can_manage: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const testResult = await testOpenRouterKey("ws123");
    expect(testResult.verified).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "/api/v1/workspaces/ws123/integrations/openrouter/test",
    );

    const deleted = await deleteOpenRouterKey("ws123");
    expect(deleted.configured).toBe(false);
    expect(fetchMock.mock.calls[1][1].method).toBe("DELETE");
  });
});
