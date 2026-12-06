import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, json, request } from "./api";
import { compressImage } from "./compression";
import { cardInput, type Card } from "./types";

afterEach(() => vi.unstubAllGlobals());

describe("API client", () => {
  it("sends JSON with cookies and parses a successful response", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );
    vi.stubGlobal("fetch", fetcher);
    expect(await request("/example", json("POST", { title: "Товар" }))).toEqual(
      { ok: true },
    );
    expect(fetcher.mock.calls[0][1].credentials).toBe("include");
    expect(fetcher.mock.calls[0][1].headers.get("Content-Type")).toBe(
      "application/json",
    );
  });
  it("preserves standardized server errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({
              status: "error",
              code: 422,
              message: "Перевірте поля",
            }),
            { status: 422 },
          ),
        ),
    );
    await expect(request("/example")).rejects.toThrow("Перевірте поля");
  });
  it("turns connection failures into actionable errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
    );
    await expect(request("/example")).rejects.toMatchObject({ status: 0 });
  });
});

describe("browser image compression", () => {
  it("limits longest edge to 1600px and removes non-image metadata", async () => {
    const close = vi.fn();
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn().mockResolvedValue({ width: 4000, height: 2000, close }),
    );
    const context = { fillStyle: "", fillRect: vi.fn(), drawImage: vi.fn() };
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => context,
      toBlob: (callback: (b: Blob) => void) =>
        callback(new Blob(["jpeg"], { type: "image/jpeg" })),
    };
    vi.stubGlobal("document", { createElement: () => canvas });
    const file = await compressImage(
      new File(["png"], "photo.png", { type: "image/png" }),
    );
    expect(canvas.width).toBe(1600);
    expect(canvas.height).toBe(800);
    expect(file.type).toBe("image/jpeg");
    expect(file.name).toBe("photo.jpg");
    expect(close).toHaveBeenCalledOnce();
  });
  it("rejects unsupported files before decoding", async () => {
    await expect(
      compressImage(new File(["html"], "x.html", { type: "text/html" })),
    ).rejects.toThrow("JPG");
  });
});

it("separates editable product data from server-owned fields", () => {
  const card = {
    id: "id",
    workspace_id: "workspace",
    status: "confirmed",
    version: 4,
    image_url: "/private",
    sku: "001",
    title: "Товар",
  } as Card;
  expect(cardInput(card)).toEqual({ sku: "001", title: "Товар" });
});
