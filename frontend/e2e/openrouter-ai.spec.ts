import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

const key = "sk-or-v1-browser-test-fixture";
const betaCode = "PCM-BETA-2026";
const originalTitle = "Бездротові навушники Sony WH-1000XM5 чорні";
const listingTitle = "Навушники Sony WH-1000XM5 з шумозаглушенням";
const description = "Навушники Sony допомагають зосередитися вдома та в подорожі.";
const keyword = "навушники Sony";
const cover = "https://example.org/openrouter-fixture.jpg";
const id = () => randomUUID().slice(0, 8);

const channel = {
  title: listingTitle, description, searchKeywords: [keyword, "безпровідні навушники Sony"],
  bulletHighlights: ["Зручна посадка"], suggestedCategoryPath: "Електроніка → Навушники",
};
const result = {
  normalizedTitle: listingTitle, description, shortSummary: "Навушники для роботи й подорожей.",
  category: "Електроніка", brand: "Sony",
  alternativeTitles: { rozetka: listingTitle, prom: "Навушники Sony WH-1000XM5", monomarket: "Sony WH-1000XM5 чорні" },
  universalTitles: ["Навушники Sony для подорожей", "Бездротові Sony WH-1000XM5"],
  attributes: [
    { name: "Колір", value: "Чорний", confidence: "high" },
    { name: "Модель", value: "WH-1000XM5", confidence: "high" },
    { name: "Інтерфейс підключення", value: "Bluetooth", confidence: "high" },
    { name: "Конструкція", value: "Повнорозмірні", confidence: "high" },
    { name: "Шумозаглушення", value: "Активне", confidence: "high" },
    { name: "Тип підключення", value: "Бездротовий", confidence: "high" },
  ],
  marketplaces: { rozetka: channel, prom: channel, monomarket: channel },
  seoKeywords: [keyword], images: [{ order: 0, altText: "Чорні навушники Sony", tags: ["навушники"] }],
};

async function signIn(page: Page, route = "/products") {
  const password = "PCM-testing-Strong-password-720!";
  const registration = await page.request.post("/api/auth/register", {
    data: {
      email: "openrouter-" + id() + "@example.com", password, confirm_password: password,
      full_name: "Олена Перевірка", workspace_name: "Каталог перевірки AI", invite_code: betaCode,
    },
  });
  expect(registration.status()).toBe(201);
  const { workspaces } = await registration.json();
  expect((await page.request.post("/api/v1/auth/onboarding/complete")).ok()).toBeTruthy();
  await page.goto("/#" + route);
  await page.getByLabel("Спеціальний інвайт-код").fill(betaCode);
  await page.getByRole("button", { name: "Увійти в PCM Early Access" }).click();
  return "/api/v1/workspaces/" + workspaces[0].id;
}

async function seed(page: Page, base: string, sku: string) {
  const response = await page.request.post(base + "/products", {
    data: { sku, title: "Картка " + sku, price: 100, category: "Електроніка", image_urls: [cover] },
  });
  expect(response.ok()).toBeTruthy();
  return response.json();
}

test("migrates the Settings key, probes generation, autofills four tabs, and persists bulk enrichment", async ({ page }) => {
  await page.addInitScript((token) => localStorage.setItem("pcm_openrouter_key", token), key);
  const requests: Array<{ operation: string; tokens: number | undefined; model: string | undefined }> = [];
  await page.route("**/api/ai/openrouter?*", async (route) => {
    if (route.request().method() === "GET") return route.continue();
    const request = route.request().postDataJSON();
    const headers = await route.request().allHeaders();
    expect(headers["x-openrouter-key"]).toBe(key);
    expect(headers["x-openrouter-model"]).toBeTruthy();
    requests.push({ operation: request.operation, tokens: request.completion?.max_tokens, model: request.completion?.model });
    if (request.operation === "key") {
      return route.fulfill({ json: { origin: "openrouter", data: { label: "Тестовий ключ", usage: 1.25, limit: 15 } } });
    }
    expect(request.completion).not.toHaveProperty("response_format");
    const content = request.completion.max_tokens === 20 ? "Готово" :
      "<think>Технічні міркування</think>\n```json\n" + JSON.stringify(result) + "\n```";
    return route.fulfill({ json: {
      origin: "openrouter", model: "openai/gpt-4o-mini", choices: [{ message: { content } }],
      usage: { prompt_tokens: 50, completion_tokens: 100, total_tokens: 150 },
    } });
  });

  const base = await signIn(page, "/settings");
  const settings = page.getByRole("region", { name: "Інтеграція OpenRouter" });
  await expect(settings.getByLabel("API-ключ OpenRouter", { exact: true })).toHaveValue(key);
  await settings.getByRole("button", { name: "Перевірити з’єднання та генерацію" }).click();
  await expect(settings.getByText(/OpenRouter підтвердив з’єднання та генерацію!/)).toBeVisible();
  expect(requests.slice(0, 2).map(({ operation, tokens }) => [operation, tokens])).toEqual([["key", undefined], ["completion", 20]]);
  await settings.getByText(/AI Журнал та діагностика/).click();
  await expect(settings.getByText(/Токенів: 150/)).toBeVisible();

  const secondTab = await page.context().newPage();
  await secondTab.addInitScript(() => sessionStorage.setItem("pcm_beta_unlocked", "true"));
  await secondTab.goto("/#/settings");
  const modelSelect = settings.getByRole("combobox", { name: "Модель OpenRouter", exact: true });
  await modelSelect.selectOption("openai/gpt-4o-mini");
  await expect(secondTab.getByRole("combobox", { name: "Модель OpenRouter", exact: true })).toHaveValue("openai/gpt-4o-mini");
  await secondTab.close();

  await page.goto("/#/products");
  await page.getByRole("button", { name: "Додати товар", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Новий товар" });
  const title = dialog.getByLabel("Назва товару", { exact: true });
  const basic = dialog.getByRole("tab", { name: "Основне" });
  const attributes = dialog.getByRole("tab", { name: "Характеристики" });
  const marketplaces = dialog.getByRole("tab", { name: "Маркетплейси" });
  const photos = dialog.getByRole("tab", { name: "Фото" });
  await title.fill(originalTitle);
  await dialog.getByRole("button", { name: "AI Автозаповнити всю картку" }).click();
  await expect(title).toHaveValue(listingTitle);
  await expect(dialog.getByLabel("Категорія", { exact: true })).toHaveValue("Електроніка");
  await expect(dialog.getByLabel("Бренд", { exact: true })).toHaveValue("Sony");
  await expect(dialog.locator("[data-field=description]")).toContainText(description);
  await attributes.click();
  await expect(dialog.getByTitle("Значення запропонував ШІ")).toHaveCount(7);
  await marketplaces.click();
  await expect(dialog.getByLabel("Назва для Rozetka")).toHaveValue(listingTitle);
  await expect(dialog.getByLabel("Назва для Prom.ua")).toHaveValue(listingTitle);
  await expect(dialog.getByLabel("Назва для Monomarket")).toHaveValue(listingTitle);
  await expect(dialog.getByRole("button", { name: "Видалити пошукову фразу " + keyword, exact: true })).toHaveCount(3);
  await dialog.getByRole("button", { name: "Скасувати AI-зміни" }).click();
  await basic.click();
  await expect(title).toHaveValue(originalTitle);
  await expect(dialog.getByLabel("Бренд", { exact: true })).toHaveValue("");

  await dialog.getByRole("button", { name: "AI Заголовок", exact: true }).click();
  await dialog.getByRole("button", { name: /Для Prom.ua ·/ }).click();
  await expect(title).toHaveValue(result.alternativeTitles.prom);
  await dialog.getByRole("button", { name: /Визначити категорію та бренд/ }).click();
  await expect(dialog.getByLabel("Бренд", { exact: true })).toHaveValue("Sony");
  await dialog.getByRole("button", { name: /Згенерувати SEO-опис/ }).click();
  await expect(dialog.locator("[data-field=description]")).toContainText(description);
  await dialog.getByRole("button", { name: /Перекласти й адаптувати українською/ }).click();
  await expect.poll(() => requests.length).toBeGreaterThanOrEqual(7);
  await title.fill("Тест");
  await dialog.getByRole("button", { name: /Виправити помилки маркетплейсів/ }).click();
  await expect(title).toHaveValue(listingTitle);
  await attributes.click();
  await dialog.getByRole("button", { name: "AI Автозаповнити характеристики" }).click();
  await expect(dialog.getByTitle("Значення запропонував ШІ")).toHaveCount(7);
  await marketplaces.click();
  await dialog.getByRole("button", { name: /AI Оптимізувати під Rozetka/ }).click();
  await expect(dialog.getByLabel("Опис для Monomarket")).toHaveValue(description);
  await photos.click();
  await dialog.getByLabel("URL фото товару").fill(cover);
  await dialog.getByRole("button", { name: "Додати URL" }).click();
  await dialog.getByRole("button", { name: "AI Підписи й теги фото" }).click();
  await expect(dialog.getByLabel("Альтернативний текст")).toHaveValue("Чорні навушники Sony");
  await expect(dialog.getByLabel("Теги фото")).toHaveValue("навушники");
  await basic.click();
  await dialog.getByLabel("Артикул", { exact: true }).fill("OR-SINGLE");
  await dialog.getByRole("button", { name: "Зберегти товар" }).click();
  await expect(dialog).toHaveCount(0);

  const cards = await Promise.all([seed(page, base, "OR-A"), seed(page, base, "OR-B")]);
  await page.reload();
  for (const sku of ["OR-A", "OR-B"]) await page.getByRole("checkbox", { name: "Вибрати " + sku, exact: true }).check();
  await page.getByRole("button", { name: "AI Автозаповнення", exact: true }).click();
  const batch = page.getByRole("dialog", { name: "AI Автозаповнення вибраних товарів" });
  await expect(batch.getByRole("checkbox", { name: "Заповнювати лише порожні поля" })).toBeChecked();
  await batch.getByRole("button", { name: "Почати автозаповнення" }).click();
  await expect(batch.getByText("Оброблено 2 з 2 товарів")).toBeVisible();
  await expect(batch.getByText(/Успішно: 2 · З помилками: 0/)).toBeVisible();
  await batch.getByRole("button", { name: "Готово" }).click();
  await expect(page.getByRole("button", { name: "AI Автозаповнення", exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "Вибрати OR-A", exact: true })).not.toBeChecked();
  for (const card of cards) {
    const saved = await (await page.request.get(base + "/products/" + card.id)).json();
    expect(saved.title).toBe(card.title);
    expect(saved.description).toBe(description);
    expect(saved.attributes["Бренд"]).toBe("Sony");
    expect(saved.image_metadata[cover].altText).toBe("Чорні навушники Sony");
    expect(saved.marketplace_overrides.prom.searchKeywords).toContain(keyword);
  }
});

test("uses direct OpenRouter when the proxy is absent and stays usable at 375px", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.addInitScript((token) => sessionStorage.setItem("openrouter_api_key", token), key);
  await page.route("**/api/ai/openrouter?*", (route) => route.fulfill({ status: 404, json: { detail: "Not Found" } }));
  const calls: string[] = [];
  await page.route("https://openrouter.ai/api/v1/**", async (route) => {
    const request = route.request();
    expect((await request.allHeaders()).authorization).toBe("Bearer " + key);
    const pathname = new URL(request.url()).pathname;
    calls.push(pathname);
    await route.fulfill({
      headers: { "Access-Control-Allow-Origin": "*" },
      json: pathname.endsWith("/key") ? { data: { usage: 0, limit: 10 } } :
        { model: "openai/gpt-4o-mini", choices: [{ message: { content: "Готово" } }] },
    });
  });
  await signIn(page, "/settings");
  const settings = page.getByRole("region", { name: "Інтеграція OpenRouter" });
  await settings.getByRole("button", { name: "Перевірити з’єднання та генерацію" }).click();
  await expect(settings.getByText(/генерацію! Модель:/)).toBeVisible();
  expect(calls).toEqual(["/api/v1/key", "/api/v1/chat/completions"]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test("uses an existing workspace key with a repaired model preference and retains completed saves after cancelling", async ({ page }) => {
  const base = await signIn(page);
  const stored = await page.request.put(base + "/integrations/openrouter", { data: { token: key, model: "gpt-4" } });
  expect(stored.ok()).toBeTruthy();
  const cards = await Promise.all(["OR-CANCEL-A", "OR-CANCEL-B", "OR-CANCEL-C"].map((sku) => seed(page, base, sku)));

  let releaseThird!: () => void;
  const thirdCanReply = new Promise<void>((resolve) => { releaseThird = resolve; });
  let thirdStarted = false;
  let attempts = 0;
  await page.route("**/api/ai/openrouter?*", async (route) => {
    if (route.request().method() === "GET") return route.continue();
    const headers = await route.request().allHeaders();
    expect(headers["x-openrouter-key"]).toBeUndefined();
    expect(headers["x-openrouter-model"]).toBe("openrouter/auto");
    if (++attempts === 3) {
      thirdStarted = true;
      await thirdCanReply;
    }
    await route.fulfill({ json: { origin: "openrouter", model: "openai/gpt-4o-mini",
      choices: [{ message: { content: JSON.stringify(result) } }],
    } }).catch(() => {});
  });

  await page.reload();
  for (const card of cards)
    await page.getByRole("checkbox", { name: "Вибрати " + card.sku, exact: true }).check();
  await page.getByRole("button", { name: "AI Автозаповнення", exact: true }).click();
  const batch = page.getByRole("dialog", { name: "AI Автозаповнення вибраних товарів" });
  await batch.getByRole("button", { name: "Почати автозаповнення" }).click();
  try {
    await expect.poll(() => thirdStarted).toBe(true);
    await batch.getByRole("button", { name: "Зупинити обробку" }).click();
    await expect(batch.getByText(/Обробку зупинено/)).toBeVisible();
    await expect(batch.getByText(/Успішно: 2/)).toBeVisible();
  } finally {
    releaseThird();
  }
  const saved = await Promise.all(cards.map(async (card) => (await page.request.get(base + "/products/" + card.id)).json()));
  expect(saved.filter((card) => card.description === description)).toHaveLength(2);
});
