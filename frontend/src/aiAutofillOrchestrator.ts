import {
  buildAttributesAutofillPrompt, buildCategoryAndBrandPrompt, buildDescriptionPrompt,
  buildFullProductAutofillPrompt, buildImagesPrompt, buildMarketplaceOptimizationPrompt,
  buildTitleVariantsPrompt, buildTranslateAndLocalizePrompt, buildValidationAutoFixPrompt,
} from "./aiPrompts";
import { categoryAttributes, categoryAttributeNames } from "./categoryAttributes";
import { authorizedHeaders } from "./api";
import { getAllCategories, getCategoryAttributes, getCategorySchema } from "./categorySchemas";
import { extractAndRepairJson } from "./openRouterJson";
import { compressImageToDataUrl } from "./imageProcessor";
import { imageStorageService } from "./imageStorageService";
import { executeOpenRouterCompletion } from "./openRouterService";
import { productBrand, toProduct } from "./pcmProduct";
import { persistProduct, type CatalogScope } from "./productStorageService";
import { parseAttributes, plainToHtml, type AttributeRow } from "./productEditorUtils";
import { cardInput, MARKETPLACE_IDS, type Card, type CardInput, type Product, type ProductAttribute, type ValidationIssue } from "./types";
import type {
  AIActionType, AIAttributeSuggestion, AIImageSuggestion, AIMarketplaceChannelContent, AIPrompt,
  AIProductAutofillResult, AIProductSuggestion, AIToneOfVoice, OpenRouterConnection,
} from "./types/openrouter";

export const aiCategories = [...new Set([...Object.keys(categoryAttributes), ...getAllCategories()])];
const brandNames = new Set(["бренд", "brand", "виробник", "vendor"]);
const keyOf = (value: string) => value.trim().replace(/[’‘]/g, "'").toLocaleLowerCase("uk");
const isBrand = (value: string) => brandNames.has(keyOf(value));
const blank = (value?: string | null) => !value?.trim();

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown, limit = 10000) {
  if (typeof value !== "string") return "";
  const normalized = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim();
  return /^(?:невідомо|не вказано|не зазначено|не визначено|null|n\/a|—)$/i.test(normalized) ? "" : normalized.slice(0, limit);
}

function title(value: unknown, limit = 60) {
  const clean = text(value).replace(/<[^>]+>|(?:https?:\/\/|www\.)\S+|\+?\d(?:[ .()-]*\d){9,}(?!\d)/giu, "")
    .replace(/(?<![\p{L}\p{N}])(?:найкращий|топ продажів|№1 в Україні|хіт|суперціна|акція|знижка)(?![\p{L}\p{N}])/giu, "")
    .replace(/[\p{Extended_Pictographic}\uFE0F]/gu, "").replace(/\s+/g, " ").replace(/^[,;:–\s]+|[,;:–\s]+$/g, "");
  if (clean.length <= limit) return clean;
  const truncated = clean.slice(0, limit + 1);
  const boundary = truncated.lastIndexOf(" ");
  return truncated.slice(0, boundary >= limit - 15 ? boundary : limit).trimEnd();
}

function list(value: unknown, count: number, length: number) {
  return Array.isArray(value) ? [...new Set(value.map((item) => text(item, length).replace(/\s+/g, " ")).filter(Boolean))].slice(0, count) : [];
}

function names(value: unknown) {
  const data = object(value);
  return { rozetka: title(data.rozetka), prom: title(data.prom), monomarket: title(data.monomarket) };
}

function channel(value: unknown): AIMarketplaceChannelContent {
  const data = object(value);
  return {
    title: title(data.title, 150),
    description: text(data.description),
    searchKeywords: list(data.searchKeywords, 15, 100),
    bulletHighlights: list(data.bulletHighlights, 6, 220),
    suggestedCategoryPath: text(data.suggestedCategoryPath, 300),
  };
}

function attributes(value: unknown): AIAttributeSuggestion[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.flatMap((entry): AIAttributeSuggestion[] => {
    const data = object(entry);
    const name = text(data.name, 100).replace(/\s+/g, " ");
    const attributeValue = typeof data.value === "number" && Number.isFinite(data.value) ? String(data.value) : text(data.value, 500);
    if (!name || !attributeValue || seen.has(keyOf(name))) return [];
    seen.add(keyOf(name));
    return [{ name, value: attributeValue, unit: text(data.unit, 40) || undefined, confidence: data.confidence === "high" ? "high" : "medium" }];
  }).slice(0, 40);
}

export function normalizeAutofillResult(value: unknown): AIProductSuggestion {
  const data = object(value);
  const channels = object(data.marketplaces);
  const price = typeof data.suggestedRetailPriceUAH === "number" ? data.suggestedRetailPriceUAH : null;
  const photos: AIImageSuggestion[] = Array.isArray(data.images) ? data.images.flatMap((entry) => {
    const image = object(entry);
    return typeof image.order === "number" && Number.isInteger(image.order) && image.order >= 0 && image.order <= 20
      ? [{ order: image.order, altText: text(image.altText, 160), tags: list(image.tags, 6, 100) }] : [];
  }).slice(0, 21) : [];
  return {
    normalizedTitle: title(data.normalizedTitle),
    alternativeTitles: names(data.alternativeTitles),
    description: text(data.description, 4000),
    shortSummary: text(data.shortSummary, 500),
    category: text(data.category, 150),
    brand: text(data.brand, 100),
    attributes: attributes(data.attributes),
    marketplaces: { rozetka: channel(channels.rozetka), prom: channel(channels.prom), monomarket: channel(channels.monomarket) },
    seoKeywords: list(data.seoKeywords, 15, 100),
    images: photos,
    suggestedRetailPriceUAH: price && Number.isFinite(price) && price > 0 && price <= 999999999999.99 ? Math.round(price * 100) / 100 : null,
    pricingRationale: text(data.pricingRationale, 500),
  };
}

function requireOutput<T>(condition: unknown, value: T): T {
  if (!condition) throw new Error("Модель OpenRouter не повернула потрібних полів. Додайте відомості про товар або виберіть іншу модель.");
  return value;
}

export type AutofillOptions = {
  overwriteExisting: boolean;
  allowPricing: boolean;
  enableChannels: boolean;
  generateTags: boolean;
  includeHtml: boolean;
};

export function mergeAutofill(product: Product, result: AIProductSuggestion, options: AutofillOptions): Product {
  const overwrite = options.overwriteExisting;
  const choose = (current: string, next: string) => next && (overwrite || blank(current)) ? next : current;
  const category = aiCategories.find((value) => keyOf(value) === keyOf(result.category)) || "";
  const brand = choose(product.brand || "", result.brand);
  const suggested = [...result.attributes.filter((item) => !isBrand(item.name))];
  const inferred = result.attributes.find((item) => isBrand(item.name));
  if (result.brand || inferred) suggested.unshift({
    name: product.attributes.find((item) => isBrand(item.name))?.name || "Бренд",
    value: result.brand || inferred?.value || "", confidence: inferred?.confidence || "high",
  });
  const mergedAttributes = new Map(product.attributes.map((item) => [keyOf(item.name), item]));
  for (const [index, item] of suggested.entries()) {
    const key = keyOf(item.name);
    const current = mergedAttributes.get(key);
    if (current && !overwrite && !blank(current.value)) continue;
    mergedAttributes.set(key, { ...current, id: current?.id || "attr_ai_" + crypto.randomUUID() + "_" + index, name: current?.name || item.name, value: item.value, unit: item.unit });
  }
  const canSuggestPrice = options.allowPricing && (!product.currency || product.currency === "UAH") &&
    (product.costPrice ?? 0) > 0 && (!Number.isFinite(product.price) || product.price <= 0);
  const next: Product = {
    ...product, brand, category: choose(product.category, category),
    title: choose(product.title, result.normalizedTitle),
    description: choose(product.description, result.description),
    shortSummary: choose(product.shortSummary || "", result.shortSummary),
    price: canSuggestPrice && result.suggestedRetailPriceUAH ? result.suggestedRetailPriceUAH : product.price,
    seoKeywords: options.generateTags && result.seoKeywords.length && (overwrite || !product.seoKeywords?.length)
      ? result.seoKeywords : product.seoKeywords,
    attributes: [...mergedAttributes.values()],
    marketplaces: { ...product.marketplaces },
    images: product.images.map((photo) => {
      const metadata = result.images.find((item) => item.order === photo.order);
      if (!metadata) return photo;
      return {
        ...photo, altText: choose(photo.altText || "", metadata.altText),
        tags: options.generateTags && metadata.tags.length && (overwrite || !photo.tags?.length) ? metadata.tags : photo.tags,
      };
    }),
  };
  for (const id of MARKETPLACE_IDS) {
    const current = product.marketplaces[id];
    const suggestion = result.marketplaces[id];
    const suggestedTitle = suggestion.title || result.alternativeTitles[id];
    if (!suggestedTitle && !suggestion.description && !suggestion.searchKeywords.length && !suggestion.bulletHighlights.length && !suggestion.suggestedCategoryPath) continue;
    next.marketplaces[id] = {
      ...current,
      enabled: current.enabled || options.enableChannels,
      customTitle: choose(current.customTitle || "", suggestedTitle),
      customDescription: choose(current.customDescription || "", suggestion.description || ""),
      searchKeywords: options.generateTags && suggestion.searchKeywords.length && (overwrite || !current.searchKeywords?.length)
        ? suggestion.searchKeywords : current.searchKeywords,
      bulletHighlights: suggestion.bulletHighlights.length && (overwrite || !current.bulletHighlights?.length)
        ? suggestion.bulletHighlights : current.bulletHighlights,
      suggestedCategoryPath: choose(current.suggestedCategoryPath || "", suggestion.suggestedCategoryPath),
    };
  }
  return next;
}

export function makeAutofillOptions(connection: OpenRouterConnection, overwriteExisting: boolean, allowPricing: boolean): AutofillOptions {
  return { overwriteExisting, allowPricing, enableChannels: overwriteExisting && allowPricing,
    generateTags: connection.config.autoGenerateSearchTags, includeHtml: connection.config.includeHtmlFormattingInDescription };
}

type RunOptions = { connection: OpenRouterConnection; signal?: AbortSignal; onModel?: (model: string) => void };

function run<T>(
  product: Product, action: AIActionType, prompt: AIPrompt, options: RunOptions, validate: (value: unknown) => T,
) {
  return executeOpenRouterCompletion({
    ...options, ...prompt, product, action,
    parse: (content) => extractAndRepairJson(content, validate),
  });
}

export async function autofillFullProduct(
  product: Product, options: RunOptions & { merge: AutofillOptions; batch?: boolean },
): Promise<{ updatedProduct: Product; aiResult: AIProductAutofillResult }> {
  const { config } = options.connection;
  const { value, ...metrics } = await run(product, options.batch ? "batch_enrich_product" : "full_product_autofill",
    buildFullProductAutofillPrompt(product, aiCategories, config.toneOfVoice, config), options, (raw) => {
      const result = normalizeAutofillResult(raw);
      return requireOutput(result.normalizedTitle || result.description || result.attributes.length, result);
    });
  return { updatedProduct: mergeAutofill(product, value, options.merge), aiResult: { ...value, ...metrics } };
}

export function generateTitlesOnly(product: Product, options: RunOptions) {
  return run(product, "generate_titles", buildTitleVariantsPrompt(product), options, (raw) => {
    const data = object(raw);
    const alternatives = names(data.alternativeTitles);
    const universal = (Array.isArray(data.universalTitles) ? data.universalTitles : []).map((entry) => title(entry)).filter(Boolean).slice(0, 2);
    return requireOutput(Object.values(alternatives).some(Boolean) || universal.length, { alternatives, universal });
  });
}

export function generateDescriptionOnly(product: Product, options: RunOptions, toneOverride?: AIToneOfVoice) {
  const { config } = options.connection;
  return run(product, "generate_description",
    buildDescriptionPrompt(product, toneOverride || config.toneOfVoice, config.includeHtmlFormattingInDescription), options, (raw) => {
      const description = text(object(raw).description, 4000);
      return requireOutput(description, description);
    });
}

export function categorizeProduct(product: Product, options: RunOptions) {
  return run(product, "categorize_product", buildCategoryAndBrandPrompt(product, aiCategories), options, (raw) => {
    const result = normalizeAutofillResult(raw);
    return requireOutput(result.category && aiCategories.some((category) => keyOf(category) === keyOf(result.category)) || result.brand, result);
  });
}

export function autofillAttributesOnly(product: Product, options: RunOptions) {
  const schema = getCategorySchema(product.category);
  const properties = schema?.schema.properties?.attributes;
  const keys = properties && typeof properties === "object" ? Object.keys(properties.properties || {}) : [];
  return run(product, "autofill_attributes", buildAttributesAutofillPrompt(product, [...new Set([...categoryAttributeNames(product.category), ...keys])]), options, (raw) => {
    const result = normalizeAutofillResult(raw);
    return requireOutput(result.attributes.length, result);
  });
}

export function optimizeMarketplacesOnly(product: Product, options: RunOptions) {
  return run(product, "optimize_marketplaces", buildMarketplaceOptimizationPrompt(product, options.connection.config), options, (raw) => {
    const result = normalizeAutofillResult(raw);
    return requireOutput(MARKETPLACE_IDS.some((id) => result.marketplaces[id].title || result.marketplaces[id].description), result);
  });
}

export function autoFixValidationIssues(product: Product, issues: ValidationIssue[], options: RunOptions) {
  const codes = new Set(issues.map(({ code }) => code));
  const focus = issues.filter(({ code }) => code !== "MISSING_IMAGE");
  if (!focus.length) throw new Error("Додайте оригінальне фото товару, щоб пройти перевірку маркетплейсів.");
  return run(product, "fix_validation_issues", buildValidationAutoFixPrompt(product, focus, options.connection.config.includeHtmlFormattingInDescription), options, (raw) => {
    const result = normalizeAutofillResult(raw);
    const attributeNames = new Set(focus.filter(({ code }) => code.startsWith("ATTRIBUTE:")).map(({ code }) => keyOf(code.slice(10))));
    const focused = normalizeAutofillResult({
      normalizedTitle: codes.has("INVALID_TITLE") ? result.normalizedTitle : "",
      description: codes.has("MISSING_DESCRIPTION") ? result.description : "",
      brand: codes.has("MISSING_BRAND") ? result.brand : "",
      category: codes.has("MISSING_CATEGORY") ? result.category : "",
      attributes: result.attributes.filter((item) => attributeNames.has(keyOf(item.name)) || codes.has("MISSING_BRAND") && isBrand(item.name)),
      suggestedRetailPriceUAH: codes.has("INVALID_PRICE") ? result.suggestedRetailPriceUAH : null,
      pricingRationale: result.pricingRationale,
    });
    return requireOutput(focused.normalizedTitle || focused.description || focused.brand || focused.category || focused.attributes.length ||
      focused.suggestedRetailPriceUAH, focused);
  });
}

export function translateDescriptionToUkrainian(product: Product, rawSupplierText: string, options: RunOptions) {
  return run(product, "translate_to_ukrainian", buildTranslateAndLocalizePrompt(rawSupplierText, product.title, options.connection.config.includeHtmlFormattingInDescription), options, (raw) => {
    const description = text(object(raw).description, 4000);
    return requireOutput(description, description);
  });
}

export function describeProductImages(product: Product, options: RunOptions) {
  return run(product, "describe_images", buildImagesPrompt(product, options.connection.config.autoGenerateSearchTags), options, (raw) => {
    const result = normalizeAutofillResult(raw);
    return requireOutput(result.images.some(({ order, altText, tags }) => product.images.some((image) => image.order === order) && (altText || tags.length)), result);
  });
}

export async function imageForOpenRouter(url: string, signal: AbortSignal) {
  const cached = await imageStorageService.get(url).catch(() => undefined);
  if (cached) return cached.dataUrl;
  const target = new URL(url, window.location.origin);
  const sameOrigin = target.origin === window.location.origin;
  const response = await fetch(target, {
    signal, credentials: sameOrigin ? "same-origin" : "omit",
    headers: sameOrigin ? authorizedHeaders() : undefined, redirect: "error",
  }).catch(() => {
    signal.throwIfAborted();
    throw new Error("Не вдалося завантажити фото для розпізнавання. Додайте файл фото в редакторі.");
  });
  if (!response.ok) throw new Error("Не вдалося відкрити фото. Додайте його повторно.");
  const blob = await response.blob();
  const image = await compressImageToDataUrl(new File([blob], "товар", { type: blob.type }));
  return image.dataUrl;
}

export function recognizeProductPhoto(product: Product, imageUrl: string, options: RunOptions, instruction = "") {
  const config = options.connection.config;
  const prompt = buildFullProductAutofillPrompt(product, aiCategories, config.toneOfVoice, config);
  return executeOpenRouterCompletion({
    ...options, ...prompt, imageUrl, product, action: "generate_from_photo",
    systemPrompt: prompt.systemPrompt + "\nПроаналізуй фото товару. Якщо товар не можна впевнено розпізнати, поверни {\"unrecognized\":true}. " +
      "Для нової картки можеш оцінити ціну, лише коли користувач просить про це. Не стверджуй, що перевіряв ціни магазину.",
    userPrompt: JSON.stringify({ дані: JSON.parse(prompt.userPrompt), завдання: instruction.trim().slice(0, 2000) }),
    parse: (content) => extractAndRepairJson(content, (raw) => {
      if (object(raw).unrecognized === true) throw new Error("Не вдалося розпізнати товар. Завантажте чіткіше фото.");
      const result = normalizeAutofillResult(raw);
      return requireOutput(result.normalizedTitle, result);
    }),
  });
}

export function answerCatalogQuestion(question: string, options: RunOptions) {
  return executeOpenRouterCompletion({
    ...options, action: "catalog_assistant", maxTokens: 700,
    systemPrompt: "Ти — помічник користувача каталогу PCM. Відповідай коротко й природною українською. " +
      "Допомагай лише з веденням товарів, каталогів, імпортом, запасами й українськими маркетплейсами. " +
      "Не заявляй, що виконав дію або маєш доступ до каталогу. Відхиляй запити поза цією темою. Поверни звичайний текст.",
    userPrompt: question.trim().slice(0, 2000),
    parse: (content) => content.slice(0, 4000),
  });
}

function safeDescription(value: string, html: boolean) {
  if (!html) return { plain: value, rich: plainToHtml(value) };
  const withoutScripts = value.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  const plain = withoutScripts.replace(/<\/(?:p|li|ol|ul)>|<br\s*\/?>/gi, "\n").replace(/<[^>]*>/g, "").trim();
  const rich = withoutScripts.replace(/<[^>]*>|[&<>]/g, (part) =>
    /^<\/?(?:p|br|ul|ol|li|strong|em)\s*\/?>$/i.test(part) ? part : /^[&<>]$/.test(part) ?
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[part] || "") : "",
  );
  return { plain, rich: /^<(?:p|ul|ol)>/i.test(rich.trim()) ? rich : plainToHtml(plain) };
}

export function productFromDraft(form: CardInput, rows: AttributeRow[], original?: string | null, card?: Card): Product {
  const product = toProduct({ ...card, ...form, id: card?.id || "draft", status: card?.status || "draft",
    workspace_id: card?.workspace_id || "", version: card?.version || 1, image_url: original,
    attributes: {} });
  product.attributes = rows.filter((item) => item.key.trim()).map(({ id, key, value }) => ({ id, name: key, value }));
  product.brand = productBrand(Object.fromEntries(rows.map(({ key, value }) => [key, value])));
  return product;
}

function updatedAttribute(attribute: ProductAttribute, current: AttributeRow | undefined, category: string): AttributeRow {
  const categorySchema = getCategorySchema(category);
  const definition = getCategoryAttributes(categorySchema)[attribute.name];
  const schema = typeof definition === "object" ? definition : undefined;
  const kind = schema?.type;
  let value = attribute.value;
  let type: AttributeRow["type"] = "text";
  if ((current?.type === "number" || kind === "number" || kind === "integer") && value.trim() && Number.isFinite(Number(value.replace(",", ".")))) {
    value = String(Number(value.replace(",", ".")));
    type = "number";
  } else if ((current?.type === "boolean" || kind === "boolean") && /^(так|ні|true|false)$/i.test(value)) {
    value = /^(так|true)$/i.test(value) ? "true" : "false";
    type = "boolean";
  } else if (attribute.unit && !/[^0-9]$/.test(value)) {
    value += " " + attribute.unit;
  }
  if (schema?.enum) {
    const exact = schema.enum.find((entry) => typeof entry === "string" && keyOf(entry) === keyOf(value));
    if (typeof exact === "string") value = exact;
  }
  return { id: attribute.id, key: attribute.name, value, type, aiFilled: true };
}

export function applyAutofillToDraft(
  form: CardInput, rows: AttributeRow[], previous: Product, updated: Product, options: AutofillOptions,
): { form: CardInput; rows: AttributeRow[] } {
  const changed = updated.description !== previous.description;
  const { plain, rich } = changed ? safeDescription(updated.description, options.includeHtml) : {
    plain: form.description, rich: form.translations?.uk?.description || plainToHtml(form.description),
  };
  const next: CardInput = {
    ...form, title: updated.title, description: plain, category: updated.category, short_summary: updated.shortSummary,
    price: updated.price !== previous.price && Number.isFinite(updated.price) ? String(updated.price) : form.price,
    seo_tags: updated.seoKeywords,
    marketplace_overrides: { ...form.marketplace_overrides },
    marketplaces: { ...form.marketplaces },
    image_metadata: { ...form.image_metadata },
  };
  if (changed || updated.title !== previous.title)
    next.translations = { ...form.translations, uk: { title: next.title, description: rich } };
  for (const id of MARKETPLACE_IDS) {
    if (updated.marketplaces[id] === previous.marketplaces[id]) continue;
    const { customTitle, customDescription, searchKeywords, bulletHighlights, suggestedCategoryPath, enabled } = updated.marketplaces[id];
    next.marketplace_overrides![id] = {
      ...form.marketplace_overrides?.[id], customTitle, searchKeywords, bulletHighlights, suggestedCategoryPath,
      ...(customDescription !== previous.marketplaces[id].customDescription && customDescription ?
        { customDescription: safeDescription(customDescription, options.includeHtml).plain } : {}),
    };
    if (enabled !== previous.marketplaces[id].enabled) next.marketplaces![id] = enabled;
  }
  for (const [index, photo] of updated.images.entries()) {
    if (photo !== previous.images[index])
      next.image_metadata![photo.url] = { altText: photo.altText, tags: photo.tags };
  }
  const previousById = new Map(previous.attributes.map((item) => [item.id, item]));
  const rowsById = new Map(rows.map((row) => [row.id, row]));
  const nextRows = new Map(rowsById);
  for (const attribute of updated.attributes) {
    if (attribute === previousById.get(attribute.id)) continue;
    nextRows.set(attribute.id, updatedAttribute(attribute, rowsById.get(attribute.id), next.category));
  }
  return { form: next, rows: [...nextRows.values()] };
}

export type BatchProgress = {
  processed: number; total: number; succeeded: number; failed: number; queued: number;
  active: string[]; errors: Array<{ sku: string; message: string }>;
};

export async function batchEnrichProducts(cards: Card[], options: {
  connection: OpenRouterConnection; scope: CatalogScope; overwriteExisting: boolean; allowPricing: boolean;
  onProgress: (state: BatchProgress) => void; onSaved: (card: Card) => void; signal: AbortSignal;
}) {
  const progress: BatchProgress = { processed: 0, total: cards.length, succeeded: 0, failed: 0, queued: 0, active: [], errors: [] };
  const notify = () => options.onProgress({ ...progress, active: [...progress.active], errors: [...progress.errors] });
  const merge = makeAutofillOptions(options.connection, options.overwriteExisting, options.allowPricing);
  notify();
  for (let offset = 0; offset < cards.length && !options.signal.aborted; offset += 2) {
    const batch = cards.slice(offset, offset + 2);
    await Promise.all(batch.map(async (card) => {
      progress.active.push(card.sku);
      notify();
      try {
        const product = toProduct(card);
        const { updatedProduct } = await autofillFullProduct(product, { ...options, merge, batch: true });
        options.signal.throwIfAborted();
        const baseline = cardInput(card);
        const rows: AttributeRow[] = Object.entries(card.attributes).map(([key, value], index) => ({
          id: product.attributes[index].id, key,
          type: typeof value === "number" || typeof value === "boolean" ? typeof value as "number" | "boolean" : typeof value === "string" ? "text" : "json",
          value: product.attributes[index].value || (value === null ? "null" : ""),
        }));
        const next = applyAutofillToDraft(baseline, rows, product, updatedProduct, merge);
        const result = await persistProduct(options.scope, { ...next.form, attributes: parseAttributes(next.rows) }, card, card.version);
        progress.succeeded++;
        if (result.queued) progress.queued++;
        options.onSaved(result.card);
      } catch (cause) {
        if (options.signal.aborted) return;
        progress.failed++;
        progress.errors.push({ sku: card.sku, message: cause instanceof Error ? cause.message : "Не вдалося зберегти результат." });
      } finally {
        progress.active = progress.active.filter((sku) => sku !== card.sku);
        progress.processed = progress.succeeded + progress.failed;
        notify();
      }
    }));
    if (offset + 2 < cards.length && !options.signal.aborted) {
      await new Promise<void>((resolve) => {
        const finish = () => { clearTimeout(timer); options.signal.removeEventListener("abort", finish); resolve(); };
        const timer = setTimeout(finish, 300);
        options.signal.addEventListener("abort", finish, { once: true });
      });
    }
  }
  return progress;
}
