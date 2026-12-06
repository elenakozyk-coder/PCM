import { test, expect } from "@playwright/test";
import { account } from "./helpers";
import { artifact } from "./artifacts";

test("category recommendations and custom attributes are saved through the real editor", async ({ page }) => {
  const identity = await account(page);
  const base = `/api/v1/workspaces/${identity.workspaces[0].id}`;
  await page.goto("/#products");
  await page.getByRole("button", { name: "Додати товар", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Новий товар", exact: true });
  await editor.getByLabel("Назва товару", { exact: true }).fill("Горіхи тестові");
  await editor.getByLabel("Артикул / SKU", { exact: true }).fill("ATTR-001");
  await editor.getByRole("tab", { name: "Атрибути", exact: true }).click();
  await editor.getByLabel("Пошук категорій і характеристик").fill("горіхи");
  await editor.getByRole("button", { name: "Знайти", exact: true }).click();
  await expect(editor.locator("#attribute-results")).toContainText("1233");
  await editor.getByRole("button", { name: "горіхи", exact: true }).click();
  await editor.getByLabel("Значення Виробник", { exact: true }).fill("Northline");
  await editor.getByLabel("Нова характеристика").fill("Тестова характеристика");
  await editor.getByRole("button", { name: "Додати поле", exact: true }).click();
  await editor.getByLabel("Значення Тестова характеристика", { exact: true }).fill("Значення з таблиці");
  await editor.screenshot({ path: artifact("pcm-attribute-catalog.png") });
  await editor.getByRole("button", { name: "Зберегти товар", exact: true }).click();
  await expect(editor).toBeHidden();
  const data = await (await page.request.get(base + "/products")).json();
  expect(data.items[0].attributes).toMatchObject({ prom_category_id: "104", Виробник: "Northline", "Тестова характеристика": "Значення з таблиці" });
});

test("full Prom import displays pending until its explicit receipt check", async ({ page }) => {
  const identity = await account(page);
  const base = `/api/v1/workspaces/${identity.workspaces[0].id}`;
  expect((await page.request.put(base + "/prom/connection", { data: { prom_api_token: "mock-prom-ui-token" } })).status()).toBe(200);
  expect((await page.request.post(base + "/products", { data: { sku: "PROM-UI", title: "Тестовий товар", description: "Повний опис", price: "25", attributes: { prom_category_id: "104", Колір: "Білий" }, image_urls: ["https://example.com/photo.jpg"] } })).status()).toBe(201);
  await page.route("**/sync", async route => {
    expect(route.request().postDataJSON().destinations).toEqual(["prom"]);
    await route.fulfill({ json: { prom: { status: "pending", run_id: "mock-import-run", import_id: "123", message: "Prom прийняв файл; очікуємо результат" } } });
  });
  await page.route("**/sync/mock-import-run/prom/status", route => route.fulfill({ json: { status: "error", message: "Prom: помилка характеристики Тиск" } }));
  await page.goto("/#products");
  await page.getByLabel("Вибрати PROM-UI", { exact: true }).check();
  await page.getByRole("button", { name: /Експорт/ }).click();
  const drawer = page.getByRole("dialog", { name: "Експорт товарів", exact: true });
  await drawer.locator('input[value="xlsx"]').uncheck();
  await drawer.locator('input[value="prom_import"]').check();
  await drawer.getByRole("button", { name: /Start Sync/ }).click();
  const result = drawer.locator("[data-prom-import-result]");
  await expect(result).toContainText("очікуємо результат");
  await expect(result).not.toHaveClass(/green/);
  await result.getByRole("button", { name: "Перевірити результат" }).click();
  await expect(result).toContainText("помилка характеристики Тиск");
  await expect(result).toHaveClass("error");
});

test("Google import action opens the common column mapping and review flow", async ({ page }) => {
  const identity = await account(page);
  const base = `/api/v1/workspaces/${identity.workspaces[0].id}`;
  const uploaded = await page.request.post(base + "/supplier-imports", { multipart: {
    supplier_name: "Google snapshot", file: { name: "sheet.csv", mimeType: "text/csv", buffer: Buffer.from('sku;title;attributes\n00001;Test;"{""Колір"":""Білий""}"\n') },
  } });
  expect(uploaded.status()).toBe(201);
  const job = await uploaded.json();
  await page.route("**/supplier-imports/google-sheets", route => route.fulfill({ status: 201, json: job }));
  await page.goto("/#products");
  await page.locator('[data-action="imports"]').click();
  await page.getByRole("button", { name: "Google Таблиці → PCM", exact: true }).click();
  const mapping = page.getByRole("dialog", { name: "Зіставлення колонок", exact: true });
  await expect(mapping).toBeVisible();
  await expect(mapping.getByText("Усі характеристики · JSON", { exact: true })).toBeVisible();
  expect((await (await page.request.get(base + "/products")).json()).total).toBe(0);
});
