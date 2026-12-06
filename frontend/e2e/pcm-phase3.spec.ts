import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { artifact } from "./artifacts";

async function register(page: Page) {
  const password = "PCM-PhaseThree-test!";
  const response = await page.request.post("/api/auth/register", {
    // Isolate this suite's fixture accounts from the shared loopback abuse
    // counter. Production registration limits remain enabled and unchanged.
    headers: { "X-Forwarded-For": "198.51.100.33" },
    data: {
      email: `phase3-${randomUUID()}@example.com`,
      password,
      confirm_password: password,
      full_name: "PCM Editor",
      account_type: "Company",
      workspace_name: "PCM Five Tabs",
    },
  });
  expect(response.status()).toBe(201);
  await page.request.post("/api/v1/auth/onboarding/complete");
  const identity = await response.json();
  await page.goto("/#products");
  await page.getByRole("button", { name: "Додати товар", exact: true }).click();
  await expect(page.getByRole("tab")).toHaveCount(5);
  return { identity, base: `/api/v1/workspaces/${identity.workspaces[0].id}` };
}

test("five tabs save typed attributes, bilingual rich text, photos, channels and tags", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const { base } = await register(page);
  await page.getByLabel("Артикул", { exact: true }).fill("000-PHASE3");
  await page.getByLabel("Назва товару", { exact: true }).fill("Біла футболка");
  await page.getByLabel("Категорія", { exact: true }).fill("Одяг");
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 40;
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await page
    .getByLabel("Завантажити фото товару", { exact: true })
    .setInputFiles({
      name: "product.png",
      mimeType: "image/png",
      buffer: Buffer.from(png, "base64"),
    });
  await expect(
    page.getByRole("img", { name: "Фото товару 1", exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Характеристики", exact: true }).click();
  await page
    .getByRole("button", { name: "Додати характеристику", exact: true })
    .click();
  await page.getByLabel("Назва характеристики 1").fill("розмір");
  await page.getByLabel("Тип характеристики 1").selectOption("number");
  await page.getByLabel("Значення характеристики 1").fill("42");
  await page.getByLabel("Вага, кг").fill("0.25");
  await page.getByRole("tab", { name: "Ціни та канали" }).click();
  await page.getByLabel("Ціна", { exact: true }).fill("499.95");
  await page.getByRole("checkbox", { name: "Prom.ua", exact: true }).check();
  await page.getByRole("tab", { name: "Опис UA/RU" }).click();
  await page.getByRole("button", { name: "Жирний", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Опис (UA)", exact: true })
    .fill("Зручна футболка для щоденних образів.");
  await page
    .getByRole("button", { name: "Російська · RU", exact: true })
    .click();
  await page.getByLabel("Назва (RU)", { exact: true }).fill("Белая футболка");
  await page
    .getByRole("textbox", { name: "Опис (RU)", exact: true })
    .fill("Удобная футболка для повседневных образов.");
  await page.getByRole("tab", { name: "SEO", exact: true }).click();
  await page.getByLabel("Новий SEO-тег").fill("футболка");
  await page.getByLabel("Новий SEO-тег").press("Enter");
  await page.screenshot({
    path: artifact("pcm-phase3-editor-light.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Зберегти товар", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Новий товар", exact: true }),
  ).not.toBeVisible();
  const list = await (await page.request.get(base + "/products")).json();
  const card = list.items[0];
  expect(card.sku).toBe("000-PHASE3");
  expect(card.attributes["розмір"]).toBe(42);
  expect(card.marketplaces.prom).toBe(true);
  expect(card.translations.ru.title).toBe("Белая футболка");
  expect(card.translations.uk.description).toContain("футболка");
  expect(card.seo_tags).toEqual(["футболка"]);
  expect(card.image_urls).toHaveLength(1);
  expect(card.price).toBe("499.95");
  await page
    .getByRole("button", { name: "Редагувати 000-PHASE3", exact: true })
    .click();
  await expect(page.getByLabel("Назва товару", { exact: true })).toHaveValue(
    "Біла футболка",
  );
  await page.getByRole("tab", { name: "Ціни та канали" }).click();
  await page.getByLabel("Ціна", { exact: true }).fill("599");
  await page.keyboard.press("Control+Enter");
  await expect(
    page.getByRole("dialog", { name: "Редагування товару", exact: true }),
  ).not.toBeVisible();
  expect(
    (await (await page.request.get(base + "/products/" + card.id)).json())
      .price,
  ).toBe("599.00");
  expect(errors).toEqual([]);
});

test("zero tickets displays yellow warning while manual editing remains free", async ({
  page,
}) => {
  await page.route("**/api/v1/workspaces/*/ai/tickets", (route) =>
    route.fulfill({
      json: {
        remaining: 0,
        monthly_limit: 100,
        monthly_used: 100,
        monthly_reserved: 0,
        monthly_remaining: 0,
        pack_remaining: 0,
        pack_reserved: 0,
        renew_at: "2026-11-01T00:00:00Z",
        can_order: true,
        payment_connected: false,
        packs: [100, 500, 1000],
        ready: true,
        configured: true,
        message: "Готово",
        orders: [],
      },
    }),
  );
  await register(page);
  await expect(page.getByText(/AI-квитки вичерпано/)).toBeVisible();
  await expect(page.getByRole("button", { name: /AI Magic/ })).toBeDisabled();
  await page.getByLabel("Артикул", { exact: true }).fill("MANUAL-FREE");
  await page.getByLabel("Назва товару", { exact: true }).fill("Ручний товар");
  await page
    .getByRole("button", { name: "Зберегти товар", exact: true })
    .click();
  await expect(
    page.getByLabel("Назва MANUAL-FREE", { exact: true }),
  ).toBeVisible();
});

test("durable AI draft resumes after reload and requires explicit save", async ({
  page,
}) => {
  let submitted: Record<string, any> | null = null;
  let ready = false;
  let calls = 0;
  await page.route("**/api/v1/workspaces/*/ai/tickets", (route) =>
    route.fulfill({
      json: {
        remaining: 99,
        monthly_limit: 100,
        monthly_used: 0,
        monthly_reserved: 1,
        monthly_remaining: 99,
        pack_remaining: 0,
        pack_reserved: 0,
        renew_at: "2026-11-01T00:00:00Z",
        can_order: true,
        payment_connected: false,
        packs: [100, 500, 1000],
        ready: true,
        configured: true,
        message: "Готово",
        orders: [],
      },
    }),
  );
  await page.route("**/api/v1/workspaces/*/ai/actions**", async (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      submitted = request.postDataJSON();
      calls++;
    }
    if (!submitted)
      return route.fulfill({
        status: 404,
        json: { status: "error", code: 404, message: "Pending" },
      });
    const product = {
      ...submitted.draft,
      sku: "AI-PHASE3",
      title: "AI футболка",
      description: "Перевірте опис.",
      category: "Одяг",
      attributes: { Колір: "Білий" },
      translations: {
        uk: { title: "AI футболка", description: "<p>Перевірте опис.</p>" },
        ru: { title: "AI футболка", description: "<p>Проверьте описание.</p>" },
      },
      seo_tags: ["футболка"],
    };
    await route.fulfill({
      status: request.method() === "POST" ? 202 : 200,
      json: {
        id: "a".repeat(32),
        request_key: submitted.request_key,
        status: ready ? "succeeded" : "processing",
        message: "",
        result: ready ? { product, warnings: ["Перевірте матеріал"] } : null,
      },
    });
  });
  const { base } = await register(page);
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 20;
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await page
    .getByLabel("Завантажити фото товару", { exact: true })
    .setInputFiles({
      name: "ai.png",
      mimeType: "image/png",
      buffer: Buffer.from(png, "base64"),
    });
  await expect(
    page.getByRole("img", { name: "Фото товару 1", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: /AI Magic/ }).click();
  await expect(page.getByText("AI аналізує фото…")).toBeVisible();
  await page.reload();
  ready = true;
  await page.getByRole("button", { name: "Додати товар", exact: true }).click();
  await expect(page.getByLabel("Назва товару", { exact: true })).toHaveValue(
    "AI футболка",
  );
  expect(calls).toBe(1);
  expect(
    (await (await page.request.get(base + "/products")).json()).total,
  ).toBe(0);
  await expect(
    page.getByText("Перевірте матеріал", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Зберегти товар", exact: true })
    .click();
  await expect(
    page.getByLabel("Назва AI-PHASE3", { exact: true }),
  ).toBeVisible();
});

test("mobile dark editor fits and Boss pack requests do not grant unpaid tickets", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // Register first, then dismiss the mobile warning before opening the editor.
  const password = "PCM-PhaseThree-test!";
  const response = await page.request.post("/api/auth/register", {
    headers: { "X-Forwarded-For": "198.51.100.33" },
    data: {
      email: `phase3-mobile-${randomUUID()}@example.com`,
      password,
      confirm_password: password,
      full_name: "Mobile Boss",
      account_type: "Company",
      workspace_name: "Mobile PCM",
    },
  });
  expect(response.status()).toBe(201);
  await page.request.post("/api/v1/auth/onboarding/complete");
  const identity = await response.json();
  await page.goto("/#products");
  await page
    .getByRole("button", { name: "Закрити мобільне попередження", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Увімкнути темну тему", exact: true })
    .click();
  await page.getByRole("button", { name: "Додати товар", exact: true }).click();
  await page.getByRole("tab", { name: "Опис UA/RU" }).click();
  await expect(
    page.getByRole("textbox", { name: "Опис (UA)", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: artifact("pcm-phase3-editor-mobile-dark.png"),
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await page.goto("/#settings");
  await page
    .getByRole("button", { name: "Переглянути баланс", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Заявка на 100 квитків", exact: true })
    .click();
  await expect(
    page.getByText("100 квитків · Очікує підключення оплати", { exact: true }),
  ).toBeVisible();
  const base = `/api/v1/workspaces/${identity.workspaces[0].id}`;
  const balance = await (await page.request.get(base + "/ai/tickets")).json();
  expect(balance.remaining).toBe(100);
  expect(balance.pack_remaining).toBe(0);
});
