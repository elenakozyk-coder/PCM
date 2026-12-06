import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { artifact } from "./artifacts";

const csv = "Артикул;Назва;Ціна\nNEW;Товар;20\nBAD;Помилка;не число\n";
const sample = () => ({
  id: "import-1",
  supplier_name: "Test Supplier",
  filename: "supplier.csv",
  source_note: "CSV",
  status: "uploaded",
  total: 2,
  done: 0,
  created: 0,
  updated: 0,
  skipped: 0,
  errors: 0,
  message: "",
  revision: 0,
  summary: { create: 0, update: 0, skip: 0, error: 0 },
  sku_remaining: 5000,
  can_manage: true,
  created_at: "2026-10-18T08:00:00Z",
  finished_at: null,
  columns: [
    { key: "c0", label: "Артикул", sample: "NEW" },
    { key: "c1", label: "Назва", sample: "Товар" },
    { key: "c2", label: "Ціна", sample: "20" },
    { key: "c3", label: "Нова ціна", sample: "25" },
  ],
  fields: [
    { key: "sku", label: "Артикул / SKU" },
    { key: "title", label: "Назва" },
    { key: "price", label: "Ціна" },
  ],
  mapping: { sku: "c0", title: "c1", price: "c2" },
  mode: "create_only",
  currency: "UAH",
});

async function mocked(page: Page) {
  const state = { job: sample(), uploads: 0, starts: 0, reads: 0 };
  const prefix = "/api/v1/workspaces/import-ui/supplier-imports";
  await page.route("**/api/v1/auth/me", (route) =>
    route.fulfill({
      json: {
        user: {
          id: "owner",
          name: "Owner",
          email: "owner@example.com",
          is_guest: false,
          onboarded: true,
          expires_at: null,
        },
        workspaces: [
          {
            id: "import-ui",
            name: "Import Studio",
            account_type: "Company",
            plan: "LITE",
            mcp_enabled: false,
            product_count: 0,
          },
        ],
      },
    }),
  );
  await page.route("**/api/v1/workspaces/import-ui/products?*", (route) =>
    route.fulfill({ json: { items: [], total: 0 } }),
  );
  await page.route(
    "**/api/v1/workspaces/import-ui/supplier-imports**",
    async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.pathname === prefix && request.method() === "GET")
        return route.fulfill({
          json: {
            items: [state.job],
            active: ["processing", "queued"].includes(state.job.status)
              ? state.job
              : null,
            limits: {
              max_bytes: 10485760,
              max_rows: 30000,
              formats: ["csv", "xlsx", "xml", "yml"],
            },
          },
        });
      if (url.pathname === prefix && request.method() === "POST") {
        state.uploads += 1;
        return route.fulfill({ status: 201, json: state.job });
      }
      if (url.pathname.endsWith("/preview")) {
        const body = request.postDataJSON();
        state.job = {
          ...state.job,
          ...body,
          status: "ready",
          revision: state.job.revision + 1,
          summary: { create: 1, update: 0, error: 1, skip: 0 },
        };
        return route.fulfill({ json: state.job });
      }
      if (url.pathname.endsWith("/start")) {
        state.starts += 1;
        state.job = { ...state.job, status: "processing", done: 1, errors: 1 };
        return route.fulfill({ json: state.job });
      }
      if (url.pathname.endsWith("/cancel")) {
        state.job = {
          ...state.job,
          status: "cancelled",
          message: "Обробку зупинено",
        };
        return route.fulfill({ json: state.job });
      }
      if (url.pathname.endsWith("/rows"))
        return route.fulfill({
          json: {
            total: 2,
            items: [
              {
                row_number: 2,
                sku: "NEW",
                title: "Товар",
                price: "20",
                action: "create",
                status: "pending",
                message: "Новий товар",
                card_id: null,
              },
              {
                row_number: 3,
                sku: "BAD",
                title: "Помилка",
                price: null,
                action: "error",
                status: "error",
                message: "Ціна: потрібне число",
                card_id: null,
              },
            ],
          },
        });
      if (url.pathname === prefix + "/import-1") {
        state.reads += 1;
        return route.fulfill({ json: state.job });
      }
      return route.fulfill({ status: 404, json: { message: "Not mocked" } });
    },
  );
  return { state, prefix };
}

async function openImport(page: Page) {
  await page.goto("/#products");
  if ((page.viewportSize()?.width ?? 1440) < 768)
    await page.getByRole("button", { name: "Закрити мобільне попередження", exact: true }).click();
  await page
    .getByRole("button", { name: "Імпорт постачальника", exact: true })
    .click();
  return page.getByRole("dialog", { name: "Імпорт товарів постачальника" });
}

test("real CSV upsert validates rows, keeps old data, imports photos and restores the saved report", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("https://supplier-images.example.invalid/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#c4e9dd"/></svg>',
    }),
  );
  const registered = await page.request.post("/api/auth/register", {
    data: {
      email: `supplier-e2e-${randomUUID()}@example.com`,
      password: "Supplier-test-password!",
      confirm_password: "Supplier-test-password!",
      full_name: "Тест Імпорту",
      account_type: "Company",
      workspace_name: "Supplier Test Studio",
    },
  });
  expect(registered.status()).toBe(201);
  const session = await registered.json();
  await page.request.post("/api/v1/auth/onboarding/complete");
  const base = `/api/v1/workspaces/${session.user.workspace_id}`;
  const original = await page.request.post(base + "/products", {
    data: {
      sku: "KEEP",
      title: "Збережена назва",
      description: "Збережений опис",
      price: "40",
      currency: "UAH",
    },
  });
  expect(original.status()).toBe(200);
  const dialog = await openImport(page);
  await dialog
    .getByLabel("Постачальник", { exact: true })
    .fill("Supplier Phase Seven");
  const source =
    "Артикул;Назва;Ціна;Опис;Фото\nKEEP;;65,50;;\nNEW;Новий товар;90;Новий опис;https://supplier-images.example.invalid/one.jpg|https://supplier-images.example.invalid/two.jpg\nBAD;Невалідна ціна;не число;;\nDUP;Дублікат A;10;;\nDUP;Дублікат B;20;;\n";
  await dialog.getByLabel("Файл постачальника", { exact: true }).setInputFiles({
    name: "phase7-supplier.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(source, "utf8"),
  });
  const uploaded = page.waitForResponse(
    (response) =>
      response.url().endsWith("/supplier-imports") &&
      response.request().method() === "POST",
  );
  await dialog
    .getByRole("button", { name: "Прочитати файл", exact: true })
    .click();
  const uploadResponse = await uploaded;
  expect(uploadResponse.status()).toBe(201);
  const job = await uploadResponse.json();
  await dialog.getByLabel("Режим імпорту").selectOption("upsert");
  await dialog
    .getByRole("button", { name: "Перевірити рядки", exact: true })
    .click();
  await expect(
    dialog.getByRole("table", { name: "Рядки імпорту" }),
  ).toContainText("Ціна");
  await expect(
    dialog.getByLabel("Підсумок імпорту").getByText("Помилки").locator(".."),
  ).toContainText("3");
  expect(
    (await (await page.request.get(base + "/products")).json()).total,
  ).toBe(1);
  await page.screenshot({ path: artifact("phase7-import-preview.png") });
  await dialog
    .getByRole("button", { name: "Підтвердити та імпортувати", exact: true })
    .click();
  await expect(
    dialog.getByRole("progressbar", { name: "Прогрес імпорту" }),
  ).toHaveAttribute("aria-valuenow", "5", { timeout: 15000 });
  await expect(
    dialog
      .getByLabel("Підсумок імпорту")
      .getByText("Додано", { exact: true })
      .locator(".."),
  ).toContainText("1");
  await page.screenshot({ path: artifact("phase7-import-results.png") });
  const csvDownload = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Звіт CSV", exact: true }).click();
  const csvFile = await csvDownload;
  const report = await readFile((await csvFile.path())!, "utf8");
  expect(report).toContain("BAD");
  expect(report).toContain("DUP");
  expect(report).toContain("KEEP");
  const errorDownload = page.waitForEvent("download");
  await dialog
    .getByRole("button", { name: "Помилки Excel", exact: true })
    .click();
  const file = await errorDownload;
  expect(file.suggestedFilename()).toContain("Errors.xlsx");
  expect((await readFile((await file.path())!)).subarray(0, 2).toString()).toBe(
    "PK",
  );
  await dialog.getByRole("button", { name: "Закрити", exact: true }).click();
  await expect(page.getByLabel("Назва NEW", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Назва KEEP", { exact: true })).toHaveValue(
    "Збережена назва",
  );
  await expect(page.getByLabel("Ціна KEEP", { exact: true })).toHaveValue(
    "65.50",
  );
  const products = (await (await page.request.get(base + "/products")).json())
    .items;
  expect(products).toHaveLength(2);
  expect(
    products.find((item: { sku: string }) => item.sku === "NEW").image_urls,
  ).toHaveLength(2);
  await page.reload();
  await page
    .getByRole("button", { name: "Імпорт постачальника", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: /Supplier Phase Seven · phase7-supplier.csv/ })
    .click();
  await expect(dialog.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "5",
  );
  await expect(
    dialog.getByRole("button", {
      name: "Підтвердити та імпортувати",
      exact: true,
    }),
  ).toHaveCount(0);
  expect(
    (
      await (
        await page.request.get(base + "/supplier-imports/" + job.id)
      ).json()
    ).status,
  ).toBe("completed");
  expect(errors).toEqual([]);
});

test("background progress survives closing the dialog and cancellation preserves completed rows", async ({
  page,
}) => {
  const { state } = await mocked(page);
  state.job = {
    ...state.job,
    status: "processing",
    revision: 1,
    summary: { create: 50, update: 0, skip: 0, error: 0 },
    total: 50,
    done: 2,
    created: 2,
  };
  const dialog = await openImport(page);
  await expect(dialog.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "2",
  );
  await dialog.getByRole("button", { name: "Закрити", exact: true }).click();
  state.job = { ...state.job, done: 3, created: 3 };
  await expect(
    page.getByRole("button", { name: "Імпорт · 6%", exact: true }),
  ).toBeVisible({ timeout: 5000 });
  expect(state.reads).toBeGreaterThan(1);
  await page.getByRole("button", { name: "Імпорт · 6%", exact: true }).click();
  await dialog
    .getByRole("button", { name: "Зупинити імпорт", exact: true })
    .click();
  await expect(dialog.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "3",
  );
  await expect(dialog.getByText("Скасовано", { exact: true })).toBeVisible();
  expect(state.starts).toBe(0);
});

test("mapping changes require another review and a lost start response is recovered through GET", async ({
  page,
}) => {
  const { state, prefix } = await mocked(page);
  const dialog = await openImport(page);
  await dialog
    .getByLabel("Постачальник", { exact: true })
    .fill("Test Supplier");
  await dialog.getByLabel("Файл постачальника", { exact: true }).setInputFiles({
    name: "supplier.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await dialog
    .getByRole("button", { name: "Прочитати файл", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "Перевірити рядки", exact: true })
    .click();
  const start = dialog.getByRole("button", {
    name: "Підтвердити та імпортувати",
    exact: true,
  });
  await expect(start).toBeEnabled();
  await dialog.getByLabel("Колонка: Ціна", { exact: true }).selectOption("c3");
  await expect(start).toBeDisabled();
  await expect(
    dialog.getByText("Зіставлення змінено. Перевірте рядки повторно."),
  ).toBeVisible();
  await dialog
    .getByRole("button", { name: "Перевірити рядки", exact: true })
    .click();
  await expect(start).toBeEnabled();
  let writes = 0;
  await page.route("**" + prefix + "/import-1/start", (route) => {
    writes += 1;
    state.job = { ...state.job, status: "processing", done: 1, errors: 1 };
    return route.abort("failed");
  });
  await start.click();
  await expect(dialog.getByRole("alert")).toContainText("Відповідь втрачена");
  await dialog
    .getByRole("button", { name: "Перевірити стан", exact: true })
    .click();
  await expect(dialog.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "1",
  );
  await expect.poll(() => state.reads).toBeGreaterThan(1);
  expect(writes).toBe(1);
});

test("mobile upload validates files, recovers history errors and blocks duplicate uploads", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  const { state, prefix } = await mocked(page);
  let fail = true;
  await page.route("**" + prefix, (route) => {
    if (route.request().method() === "GET" && fail)
      return route.fulfill({
        status: 503,
        json: { message: "Історія тимчасово недоступна" },
      });
    return route.fallback();
  });
  const dialog = await openImport(page);
  await expect(dialog.getByRole("alert")).toContainText(
    "Історія тимчасово недоступна",
  );
  fail = false;
  await dialog
    .getByRole("button", { name: "Оновити історію", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  const input = dialog.getByLabel("Файл постачальника", { exact: true });
  await input.setInputFiles({
    name: "old.xls",
    mimeType: "application/vnd.ms-excel",
    buffer: Buffer.from("old format"),
  });
  await expect(dialog.getByRole("alert")).toContainText("XLSX");
  await expect(
    dialog.getByRole("button", { name: "Прочитати файл", exact: true }),
  ).toBeDisabled();
  await input.setInputFiles({
    name: "supplier.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await dialog
    .getByLabel("Постачальник", { exact: true })
    .fill("Mobile Supplier");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let writes = 0;
  await page.route("**" + prefix, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    writes += 1;
    await gate;
    await route.fulfill({ status: 201, json: state.job });
  });
  await dialog
    .getByRole("button", { name: "Прочитати файл", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "Закрити", exact: true }),
  ).toBeDisabled();
  await expect(
    dialog.getByLabel("Постачальник", { exact: true }),
  ).toBeDisabled();
  expect(writes).toBe(1);
  release();
  await expect(dialog.getByLabel("Режим імпорту")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  const bounds = await dialog.boundingBox();
  expect(bounds!.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: artifact("phase7-import-mobile-dark.png") });
});
