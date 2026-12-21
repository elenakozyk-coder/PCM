import { test, expect } from "./fixtures";
import { account } from "./helpers";
import { artifact } from "./artifacts";

test("category and custom attributes are saved through the real editor", async ({
  page,
}) => {
  const identity = await account(page);
  const base = `/api/v1/workspaces/${identity.workspaces[0].id}`;
  await page.goto("/#products");
  await page.getByRole("button", { name: "Додати товар", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Новий товар", exact: true });
  await editor.getByLabel("Назва товару", { exact: true }).fill("Горіхи тестові");
  await editor.getByLabel("Артикул", { exact: true }).fill("ATTR-001");
  await editor.getByLabel("Категорія", { exact: true }).fill("Горіхи");
  await editor.getByRole("tab", { name: "Характеристики", exact: true }).click();
  await editor
    .getByRole("button", { name: "Додати характеристику", exact: true })
    .click();
  await editor
    .getByLabel("Назва характеристики 1", { exact: true })
    .fill("Тестова характеристика");
  await editor
    .getByLabel("Значення характеристики 1", { exact: true })
    .fill("Значення з таблиці");
  await editor.screenshot({ path: artifact("pcm-attribute-catalog.png") });
  await editor
    .getByRole("button", { name: "Зберегти товар", exact: true })
    .click();
  await expect(editor).toBeHidden();
  const data = await (await page.request.get(base + "/products")).json();
  expect(data.items[0]).toMatchObject({
    category: "Горіхи",
    attributes: { "Тестова характеристика": "Значення з таблиці" },
  });
});

test("full Prom import displays pending until its explicit receipt check", async ({
  page,
}) => {
  const identity = await account(page);
  const base = `/api/v1/workspaces/${identity.workspaces[0].id}`;
  expect(
    (
      await page.request.put(base + "/prom/connection", {
        data: { prom_api_token: "mock-prom-ui-token" },
      })
    ).status(),
  ).toBe(200);
  expect(
    (
      await page.request.post(base + "/products", {
        data: {
          sku: "PROM-UI",
          title: "Тестовий товар",
          description: "Повний опис",
          price: "25",
          attributes: { prom_category_id: "104", Колір: "Білий" },
          image_urls: ["https://example.com/photo.jpg"],
        },
      })
    ).status(),
  ).toBe(200);
  await page.route("**/sync", async (route) => {
    expect(route.request().postDataJSON().destinations).toEqual(["prom"]);
    await route.fulfill({
      json: {
        prom: {
          status: "pending",
          run_id: "mock-import-run",
          import_id: "123",
          message: "Prom прийняв файл; очікуємо результат",
        },
      },
    });
  });
  await page.route("**/sync/mock-import-run/prom/status", (route) =>
    route.fulfill({
      json: { status: "error", message: "Prom: помилка характеристики Тиск" },
    }),
  );
  await page.goto("/#products");
  await page.getByLabel("Вибрати PROM-UI", { exact: true }).check();
  await page
    .locator(".table-toolbar")
    .getByRole("button", { name: /Експорт/ })
    .click();
  const drawer = page.getByRole("dialog", {
    name: "Експорт товарів",
    exact: true,
  });
  await drawer.getByLabel(/Excel/).uncheck();
  await drawer.getByLabel(/Prom\.ua/).check();
  await drawer
    .getByRole("button", {
      name: "Підтвердити й почати синхронізацію",
      exact: true,
    })
    .click();
  const result = drawer.getByTestId("export-result-prom");
  await expect(result).toContainText("очікуємо результат");
  await result
    .getByRole("button", { name: "Перевірити результат імпорту" })
    .click();
  await expect(result).toContainText("помилка характеристики Тиск");
  await expect(result.getByText("Помилка", { exact: true })).toBeVisible();
});

test("Google import action opens the common column mapping and review flow", async ({
  page,
}) => {
  const identity = await account(page);
  const base = `/api/v1/workspaces/${identity.workspaces[0].id}`;
  const uploaded = await page.request.post(base + "/supplier-imports", {
    multipart: {
      supplier_name: "Google snapshot",
      file: {
        name: "sheet.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(
          'sku;title;attributes\n00001;Test;"{""Колір"":""Білий""}"\n',
        ),
      },
    },
  });
  expect(uploaded.status()).toBe(201);
  const job = await uploaded.json();
  await page.route("**/supplier-imports/google-sheets", (route) =>
    route.fulfill({ status: 201, json: job }),
  );
  await page.goto("/#products");
  await page.locator('[data-action="imports"]').click();
  await page.getByRole("button", { name: "Google Таблиці → PCM", exact: true }).click();
  const mapping = page.getByRole("dialog", { name: "Імпорт товарів постачальника", exact: true });
  await expect(mapping).toBeVisible();
  await mapping.getByRole("button", { name: /Додаткові поля/ }).click();
  await expect(
    mapping.getByRole("combobox", {
      name: "Колонка: Усі характеристики · JSON",
      exact: true,
    }),
  ).toHaveValue("c2");
  expect((await (await page.request.get(base + "/products")).json()).total).toBe(0);
});
