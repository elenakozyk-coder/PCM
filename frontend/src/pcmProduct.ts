import { imageKey, isPrivatePhoto } from "./imageStorageService";
import type { Card, CardInput, Product, ProductStatus } from "./types";

export function productStatus(status: string): ProductStatus {
  if (status === "archived") return "archived";
  return ["confirmed", "active", "approved", "published", "synced"].includes(status) ? "active" : "draft";
}

export function productBrand(attributes: CardInput["attributes"]): string {
  for (const key of ["Бренд", "brand", "Виробник", "vendor"]) {
    const value = attributes?.[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

export function toProduct(card: Card): Product {
  const images = [...new Set([...card.image_urls, card.image_url].filter((url): url is string => !!url))];
  const marketplace = (id: "rozetka" | "prom" | "monomarket") => ({
    ...card.marketplace_overrides?.[id],
    enabled: !!card.marketplaces?.[id],
    syncStatus: card.marketplaces?.[id] ? "ready" as const : "not_configured" as const,
  });
  return {
    id: card.id,
    sku: card.sku,
    title: card.title,
    description: card.description,
    shortSummary: card.short_summary,
    seoKeywords: card.seo_tags,
    category: card.category,
    brand: productBrand(card.attributes),
    price: Number(card.price),
    currency: card.currency,
    costPrice: card.cost_price == null ? null : Number(card.cost_price),
    stock: card.stock ?? 0,
    status: productStatus(card.status),
    images: images.map((url, order) => ({
      id: imageKey(card.id, String(order)),
      url, isMain: order === 0, order,
      fileName: url.split("/").at(-1) || "",
      ...card.image_metadata?.[url],
      ...(isPrivatePhoto(url) ? { indexedDbKey: url } : {}),
    })),
    attributes: Object.entries(card.attributes || {}).map(([name, value]) => ({
      id: name, name,
      value: value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value),
    })),
    marketplaces: { rozetka: marketplace("rozetka"), prom: marketplace("prom"), monomarket: marketplace("monomarket") },
    createdAt: card.created_at || "",
    updatedAt: card.updated_at || "",
  };
}
