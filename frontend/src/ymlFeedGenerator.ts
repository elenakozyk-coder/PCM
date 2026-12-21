import type { MarketplaceId, Product } from "./types";

export type YmlShopConfig = {
  name?: string;
  company?: string;
  url?: string;
  marketplace?: MarketplaceId;
  generatedAt?: Date;
};

const validXmlText = (value: unknown) =>
  String(value ?? "").replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "");

export function escapeXml(value: unknown): string {
  return validXmlText(value).replace(/[&<>"']/g, (char) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char]!,
  );
}

function cdata(text: string): string {
  return `<![CDATA[${validXmlText(text).replace(/\]\]>/g, "]]]]><![CDATA[>")}]]>`;
}

export function publicImageUrl(value: string): string | null {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    const local = /(^|\.)(localhost|local|internal|test|invalid)$/.test(host);
    const privateIp = /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host);
    return url.protocol === "https:" && !url.username && !url.password &&
      host.includes(".") && !host.includes(":") && !local && !privateIp && url.href.length <= 1999
      ? url.href : null;
  } catch {
    return null;
  }
}

export function generateMarketplaceYmlFeed(products: Product[], config: YmlShopConfig = {}) {
  const shop = config.url || "https://pcm-production.up.railway.app";
  const date = (config.generatedAt || new Date()).toISOString().slice(0, 16).replace("T", " ");
  const eligible = [];
  const skippedTitles = [];
  const missingPublicPhotos = [];
  for (const product of products) {
    const listing = config.marketplace ? product.marketplaces[config.marketplace] : undefined;
    const price = listing?.customPrice ?? product.price;
    if (product.status !== "active" || !Number.isFinite(price) || price <= 0 ||
        (product.currency && product.currency !== "UAH") || listing?.enabled === false) {
      skippedTitles.push(product.title);
      continue;
    }
    const category = listing?.categoryCode?.trim() || product.category.trim() || "Інше";
    const urls = [...product.images].sort((a, b) => Number(b.isMain) - Number(a.isMain) || a.order - b.order)
      .map((image) => publicImageUrl(image.url)).filter((url): url is string => url !== null);
    const pictures = [...new Set(urls)].slice(0, 10);
    if (!pictures.length) missingPublicPhotos.push(product.sku);
    eligible.push({ product, price, category, pictures, title: listing?.customTitle?.trim() || product.title,
      description: listing?.customDescription?.trim() || product.description, keywords: listing?.searchKeywords || [] });
  }
  const names = [...new Set(eligible.map((offer) => offer.category))].sort((a, b) => a.localeCompare(b, "uk"));
  const categories = new Map(names.map((name, index) => [name, index + 1]));
  const categoryNodes = names.map((name) => `      <category id="${categories.get(name)}">${escapeXml(name)}</category>`);
  const offers = eligible.map(({ product, price, category, pictures, title, description, keywords }) => [
    `      <offer id="${escapeXml(product.sku || product.id)}" available="${product.stock > 0}">`,
    `        <url>${escapeXml(shop)}</url>`,
    `        <price>${price.toFixed(2)}</price>`,
    "        <currencyId>UAH</currencyId>",
    `        <categoryId>${categories.get(category)}</categoryId>`,
    `        <stock_quantity>${Math.max(0, Math.trunc(product.stock))}</stock_quantity>`,
    ...pictures.map((url) => `        <picture>${escapeXml(url)}</picture>`),
    ...(product.brand ? [`        <vendor>${escapeXml(product.brand)}</vendor>`] : []),
    `        <vendorCode>${escapeXml(product.sku)}</vendorCode>`,
    `        <name>${escapeXml(title)}</name>`,
    `        <description>${cdata(description)}</description>`,
    ...(config.marketplace === "prom" && keywords.length ? [`        <keywords>${escapeXml(keywords.join(", "))}</keywords>`] : []),
    ...product.attributes.filter((attribute) => attribute.name.trim() && attribute.value.trim()).map((attribute) =>
      `        <param name="${escapeXml(attribute.name)}"${attribute.unit ? ` unit="${escapeXml(attribute.unit)}"` : ""}>${escapeXml(attribute.value)}</param>`,
    ),
    "      </offer>",
  ].join("\n"));
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<yml_catalog date="${date}">`,
    "  <shop>",
    `    <name>${escapeXml(config.name || "PCM Enterprise")}</name>`,
    `    <company>${escapeXml(config.company || "PCM")}</company>`,
    `    <url>${escapeXml(shop)}</url>`,
    '    <currencies><currency id="UAH" rate="1"/></currencies>',
    "    <categories>", ...categoryNodes, "    </categories>",
    "    <offers>", ...offers, "    </offers>",
    "  </shop>", "</yml_catalog>", "",
  ].join("\n");
  return { xml, exported: eligible.length, skipped: skippedTitles.length, skippedTitles, missingPublicPhotos };
}

export function downloadXml(xml: string) {
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Kyiv", dateStyle: "short" }).format(new Date());
  const url = URL.createObjectURL(new Blob([xml], { type: "application/xml;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `pcm_catalog_feed_${date}.xml`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
