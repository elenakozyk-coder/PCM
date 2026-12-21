import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const frontendRequire = createRequire(new URL("../frontend/package.json", import.meta.url));
const { build } = frontendRequire("esbuild");
const dirname = fileURLToPath(new URL("../frontend/src/", import.meta.url));
const bundle = await build({
  stdin: {
    resolveDir: dirname, loader: "ts", contents: [
      'export * from "./openRouterJson";',
      'export * from "./openRouterService";',
      'export * from "./openRouterConfigService";',
      'export * from "./aiPrompts";',
      'export * from "./aiAutofillOrchestrator";',
      'export * from "./types";',
    ].join("\n"),
  },
  bundle: true, write: false, platform: "node", format: "esm", logLevel: "silent",
  define: { "import.meta.env": "{}" },
});
const ai = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
};
globalThis.window = Object.assign(new EventTarget(), {
  localStorage, sessionStorage: { getItem: () => null }, location: { origin: "http://localhost:5173" },
});
const expected = { title: "Тест", tags: ["a", "b"] };
const raw = JSON.stringify(expected);
for (const response of [
  raw,
  "```json\n" + raw + "\n```",
  "<think>[...] {відкинути}</think>\n" + raw,
  'Пояснення [у дужках] { "title": "Тест", "tags": ["a", "b",], } Далі {текст}',
]) assert.deepEqual(ai.extractAndRepairJson(response), expected);
assert.deepEqual(ai.extractAndRepairJson('Текст {поза JSON} [{"value":"рядок\nрядок, }"}]'), [{ value: "рядок\nрядок, }" }]);
assert.throws(() => ai.extractAndRepairJson("Дані без JSON"), /некоректний JSON/u);
for (const code of [401, 402, 404, 429]) assert.match(ai.translateOpenRouterError(code), new RegExp(String(code)));
assert.match(ai.translateOpenRouterError(new DOMException("", "AbortError")), /45 с/u);

const scope = "verify:workspace";
const sampleKey = "sk-or-v1-automation-fixture";
localStorage.setItem("openRouterApiKey", " " + sampleKey + " ");
assert.equal(ai.openRouterConfigService.getConfig(scope).apiKey, sampleKey);
assert.equal(ai.openRouterConfigService.getConfig("other-person:workspace").apiKey, "");
assert.equal(ai.validModelId("gpt-4"), false);
assert.equal(ai.validModelId("openai/gpt-4o-mini"), true);
const config = ai.openRouterConfigService.saveConfig(scope, {
  selectedModel: "vendor/selected", fallbackModels: ["vendor/selected", "vendor/reserve", "vendor/reserve", "openrouter/free"],
});
const connection = { scope, workspaceId: "workspace", config, proxyEnabled: true, serverConfigured: true, freeOnly: false };
assert.deepEqual(ai.candidateModels(connection), ["vendor/selected", "vendor/reserve", "openrouter/free"]);

const product = ai.productFromDraft({
  ...ai.emptyCard(), sku: "SONY-42", title: "Бездротові навушники Sony WH-1000XM5 чорні",
  category: "Електроніка", price: null, cost_price: "7500", image_urls: ["https://example.test/cover.jpg"],
}, [{ id: "color", key: "Колір", type: "text", value: "Чорний" }]);
const prompt = ai.buildFullProductAutofillPrompt(product, ["Електроніка", "Інше"], "marketplace_standard");
for (const snippet of [product.title, "Електроніка", "Колір", "Чорний", "7500"]) assert.ok(prompt.userPrompt.includes(snippet));
for (const snippet of ["Rozetka", "Prom.ua", "Monomarket", "українською", "«знижка»"]) assert.ok(prompt.systemPrompt.includes(snippet));
assert.doesNotMatch(prompt.userPrompt + prompt.systemPrompt, /undefined|NaN|example\.test/u);

const listing = {
  title: "Навушники Sony WH-1000XM5",
  description: "Опис для каналу", searchKeywords: ["навушники Sony"],
  bulletHighlights: ["Зручна посадка"], suggestedCategoryPath: "Електроніка → Навушники",
};
const suggestion = ai.normalizeAutofillResult({
  normalizedTitle: "Бездротові навушники Sony WH-1000XM5",
  description: "Зручні навушники для подорожей.",
  shortSummary: "Короткий опис навушників.", category: "Електроніка", brand: "Sony",
  attributes: [{ name: "колір", value: "Білий" }, { name: "Модель", value: "WH-1000XM5" }],
  marketplaces: { rozetka: listing, prom: listing, monomarket: listing },
  seoKeywords: ["Sony WH-1000XM5"], suggestedRetailPriceUAH: 9900, pricingRationale: "Орієнтовна націнка",
  images: [{ order: 0, altText: "Чорні навушники Sony", tags: ["навушники"] }, { order: 8, altText: "Неіснуюче фото" }],
});
const options = ai.makeAutofillOptions(connection, false, true);
const safe = ai.mergeAutofill(product, suggestion, options);
assert.equal(safe.title, product.title);
assert.equal(safe.attributes.find((row) => row.id === "color").value, "Чорний");
assert.equal(safe.attributes.find((row) => row.name === "Бренд").value, "Sony");
assert.equal(safe.price, 9900);
assert.equal(safe.images.length, 1);
assert.equal(safe.images[0].altText, "Чорні навушники Sony");
assert.equal(safe.marketplaces.prom.customDescription, listing.description);
assert.equal(safe.marketplaces.prom.enabled, false);
const full = ai.mergeAutofill(product, suggestion, ai.makeAutofillOptions(connection, true, true));
assert.equal(full.title, suggestion.normalizedTitle);
assert.equal(full.marketplaces.rozetka.enabled, true);
assert.deepEqual(full.marketplaces.monomarket.searchKeywords, listing.searchKeywords);
const mapped = ai.applyAutofillToDraft(ai.emptyCard(), [{ id: "color", key: "Колір", value: "Чорний", type: "text" }], product, full, options);
assert.equal(mapped.form.translations.uk.title, full.title);
assert.equal(mapped.form.short_summary, suggestion.shortSummary);
assert.equal(mapped.form.image_metadata[product.images[0].url].tags[0], "навушники");
assert.equal(mapped.form.marketplace_overrides.prom.suggestedCategoryPath, listing.suggestedCategoryPath);
assert.ok(mapped.rows.some((row) => row.aiFilled && row.value === "WH-1000XM5"));
assert.equal(ai.mergeAutofill({ ...product, price: 123 }, suggestion, options).price, 123);
assert.equal(ai.mergeAutofill(product, suggestion, { ...options, allowPricing: false }).price, product.price);

const call = { ...prompt, connection, action: "full_product_autofill", parse: (value) => ai.extractAndRepairJson(value) };
const requests = [];
globalThis.fetch = async (url, init) => {
  requests.push({ url, init });
  if (requests.length === 1) return Response.json({ detail: "Not Found" }, { status: 404 });
  const data = JSON.parse(init.body);
  const model = data.model || data.completion.model;
  if (model === "vendor/selected") {
    return Response.json({ error: { code: 429, message: "Тимчасовий ліміт " + sampleKey } }, { status: 429 });
  }
  return Response.json({ origin: "openrouter", model, choices: [{ message: { content: raw } }], usage: { prompt_tokens: 4, completion_tokens: 6 } });
};
const completion = await ai.executeOpenRouterCompletion(call);
assert.equal(completion.modelUsed, "vendor/reserve");
assert.equal(completion.tokensUsed.total, 10);
assert.deepEqual(completion.value, expected);
assert.equal(requests.length, 3);
assert.ok(requests[0].url.startsWith("/api/ai/openrouter?"));
assert.equal(requests[0].init.headers.get("X-OpenRouter-Key"), sampleKey);
assert.equal(requests[0].init.headers.get("X-OpenRouter-Model"), "vendor/selected");
assert.equal(requests[1].url, "https://openrouter.ai/api/v1/chat/completions");
assert.equal(requests[1].init.headers.Authorization, "Bearer " + sampleKey);
assert.equal(requests[1].init.credentials, "omit");
assert.ok(!("response_format" in JSON.parse(requests[1].init.body)));
assert.deepEqual(ai.readAITelemetry(scope).map((entry) => entry.status), ["fallback_success", "error"]);
assert.ok(!localStorage.getItem(ai.AI_TELEMETRY_KEY).includes(sampleKey));

for (const status of [401, 402]) {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({ origin: "openrouter", error: { code: status } }, { status });
  };
  await assert.rejects(ai.executeOpenRouterCompletion(call), { status });
  assert.equal(calls, 1);
}

let calls = 0;
globalThis.fetch = async () => {
  calls++;
  return Response.json({ origin: "openrouter", error: { code: 404 } }, { status: 404 });
};
await assert.rejects(ai.executeOpenRouterCompletion({ ...call, connection: { ...connection, config: { ...config, enableAutoFallback: false } } }), { status: 404 });
assert.equal(calls, 1);

const operations = [];
globalThis.fetch = async (_, init) => {
  const input = JSON.parse(init.body);
  operations.push(input.operation);
  if (input.operation === "key") return Response.json({ origin: "openrouter", data: { usage: 2.5, limit: 10, is_free_tier: false } });
  assert.equal(input.completion.max_tokens, 20);
  return Response.json({ origin: "openrouter", model: "vendor/reserve", choices: [{ message: { content: "Готово" } }] });
};
const verified = await ai.verifyOpenRouterConnection(connection);
assert.deepEqual(operations, ["key", "completion"]);
assert.equal(verified.credits.usage, 2.5);
assert.match(verified.message, /підтвердив з’єднання та генерацію/u);

console.log("OpenRouter: JSON repair, key migration, completion probe, localized errors, model fallback, prompts and product mapping passed.");
