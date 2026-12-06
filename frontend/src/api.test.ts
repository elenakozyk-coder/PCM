import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  authorizedHeaders,
  authRequest,
  download,
  json,
  request,
  setAccessToken,
} from "./api";

describe("authenticated HTTP client", () => {
  let events: EventTarget;
  beforeEach(() => {
    events = new EventTarget();
    vi.stubGlobal(
      "window",
      Object.assign(events, {
        setTimeout: (callback: () => void) => {
          callback();
          return 0;
        },
      }),
    );
    setAccessToken("jwt-in-tab-memory");
  });
  afterEach(() => {
    setAccessToken(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("forwards the Bearer token and cookie on JSON requests", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ ok: true })));
    vi.stubGlobal("fetch", fetcher);
    await request("/workspaces/w/products", json("POST", { title: "Product" }));
    const [path, options] = fetcher.mock.calls[0];
    expect(path).toBe("/api/v1/workspaces/w/products");
    expect(options.headers.get("Authorization")).toBe(
      "Bearer jwt-in-tab-memory",
    );
    expect(options.headers.get("Content-Type")).toBe("application/json");
    expect(options.credentials).toBe("include");
  });

  it("preserves the browser's multipart boundary on authenticated image uploads", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetcher);
    await request("/workspaces/w/batches", {
      method: "POST",
      body: new FormData(),
    });
    expect(fetcher.mock.calls[0][1].headers.has("Content-Type")).toBe(false);
    expect(fetcher.mock.calls[0][1].headers.has("Authorization")).toBe(true);
  });

  it("treats a wrong password as a form error and a protected 401 as session expiry", async () => {
    const expired = vi.fn();
    events.addEventListener("session-expired", expired);
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation(() =>
          Promise.resolve(
            new Response(JSON.stringify({ message: "Invalid credentials" }), {
              status: 401,
            }),
          ),
        ),
    );
    await expect(
      authRequest(
        "/login",
        json("POST", {
          email: "person@example.com",
          password: "wrong-password",
        }),
      ),
    ).rejects.toMatchObject({ status: 401 });
    expect(expired).not.toHaveBeenCalled();
    await expect(request("/workspaces/w/products")).rejects.toBeInstanceOf(
      ApiError,
    );
    expect(expired).toHaveBeenCalledOnce();
    expect(authorizedHeaders().has("Authorization")).toBe(false);
  });

  it("does not log a user out on a temporary network failure", async () => {
    const expired = vi.fn();
    events.addEventListener("session-expired", expired);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
    );
    await expect(request("/auth/me")).rejects.toMatchObject({ status: 0 });
    expect(expired).not.toHaveBeenCalled();
    expect(authorizedHeaders().get("Authorization")).toContain(
      "jwt-in-tab-memory",
    );
  });

  it("authenticates file downloads through the same token and cookie", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response(new Blob(["report"])));
    vi.stubGlobal("fetch", fetcher);
    const anchor = { href: "", download: "", click: vi.fn() };
    vi.stubGlobal("document", { createElement: () => anchor });
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    await download("/workspaces/w/logs/export/xlsx", "logs.xlsx");
    expect(fetcher.mock.calls[0][1].headers.get("Authorization")).toBe(
      "Bearer jwt-in-tab-memory",
    );
    expect(fetcher.mock.calls[0][1].credentials).toBe("include");
    expect(anchor.download).toBe("logs.xlsx");
    expect(anchor.click).toHaveBeenCalledOnce();
  });
});
