import { describe, expect, it } from "vitest";
import { mergeCategoryAttributes } from "./categoryAttributes";
import { imageKey, isPrivatePhoto, isStagedPhoto } from "./imageStorageService";
import type { Product } from "./types";
import { generateMarketplaceYmlFeed } from "./ymlFeedGenerator";

describe("TC-21 / TC-22 / TC-28 core helpers", () => {
  it("loads category templates while preserving entered and custom attributes", () => {
    const initial = [
      { id: "1", key: "Бренд", type: "text" as const, value: "Samsung", suggested: true },
      { id: "2", key: "Кастомний параметр", type: "text" as const, value: "Так" },
      { id: "3", key: "Ємність акумулятора", type: "text" as const, value: "", suggested: true },
    ];
    const next = mergeCategoryAttributes(initial, "Одяг та взуття");
    const keys = next.map((row) => row.key);
    expect(keys).toContain("Розмір");
    expect(keys).toContain("Склад тканини");
    expect(keys).toContain("Кастомний параметр");
    expect(keys).not.toContain("Ємність акумулятора");
    expect(next.find((row) => row.key === "Бренд")?.value).toBe("Samsung");
  });

  it("formats IndexedDB image keys by productId and imageId", () => {
    const key = imageKey("prod-123", "img-456");
    expect(key).toBe("prod-123_img-456");
    expect(isStagedPhoto(`pcm-media:${key}`)).toBe(true);
    expect(isPrivatePhoto(`pcm-media:${key}`)).toBe(true);
    expect(isPrivatePhoto("/api/v1/workspaces/ws-1/assets/asset-9")).toBe(true);
  });

  it("generates valid YML 2.0 XML escaping XML chars and CDATA terminators", () => {
    const base: Product = {
      id: "p1",
      sku: "SKU-1",
      title: 'Кабель & Адаптер "Pro" <2м>',
      description: "Опис з ]]> всередині & символами",
      category: "Електроніка",
      brand: "Baseus",
      price: 499.5,
      currency: "UAH",
      costPrice: 250,
      stock: 5,
      status: "active",
      images: [
        { id: "i2", url: "https://cdn.example.com/2.jpg", fileName: "2.jpg", isMain: false, order: 1 },
        { id: "i1", url: "https://cdn.example.com/1.jpg", fileName: "1.jpg", isMain: true, order: 0 },
      ],
      attributes: [{ id: "a1", name: "Колір", value: 'Чорний & "Мат"' }],
      marketplaces: {
        rozetka: { enabled: true, syncStatus: "ready" },
        prom: { enabled: true, syncStatus: "ready" },
        monomarket: { enabled: true, syncStatus: "ready" },
      },
      createdAt: "",
      updatedAt: "",
    };
    const draft: Product = { ...base, id: "p2", sku: "SKU-2", title: "Чернетка", status: "draft" };
    const zeroPrice: Product = { ...base, id: "p3", sku: "SKU-3", title: "Без ціни", price: 0 };

    const result = generateMarketplaceYmlFeed([base, draft, zeroPrice], {
      name: "Test Shop",
      generatedAt: new Date("2026-12-16T10:00:00Z"),
    });

    expect(result.exported).toBe(1);
    expect(result.skipped).toBe(2);
    expect(result.xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(result.xml).toContain("<name>Кабель &amp; Адаптер &quot;Pro&quot; &lt;2м&gt;</name>");
    expect(result.xml).toContain("<![CDATA[Опис з ]]]]><![CDATA[> всередині & символами]]>");
    expect(result.xml).toContain('<param name="Колір">Чорний &amp; &quot;Мат&quot;</param>');
    const firstPic = result.xml.indexOf("https://cdn.example.com/1.jpg");
    const secondPic = result.xml.indexOf("https://cdn.example.com/2.jpg");
    expect(firstPic).toBeGreaterThan(-1);
    expect(firstPic).toBeLessThan(secondPic);
  });
});
