import { test, expect, type Page } from "@playwright/test";
import { artifact } from "./artifacts";
import type { Card } from "../src/types";

const shirt = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="220" viewBox="0 0 300 220"><rect width="300" height="220" fill="#f1f7f5"/><path d="M109 37L67 60 44 104 79 121 94 98 94 192 206 192 206 98 221 121 256 104 233 60 191 37 175 49 125 49Z" fill="#e7e4dc" stroke="#cbc8bf" stroke-width="3"/><path d="M125 40Q150 69 175 40" fill="none" stroke="#bcb8ad" stroke-width="4"/></svg>')}`;
const baseCard: Card = {
  id: "card-1",
  workspace_id: "grid-ui",
  sku: "TSH-001",
  barcode: "4820000000012",
  title: "Футболка Everyday Cotton",
  description:
    "Базова футболка для щоденного гардероба.\n\nМ’яка тканина й вільний силует.",
  category: "Футболки",
  price: "499.00",
  currency: "UAH",
  attributes: { color: "Молочний" },
  image_urls: [shirt],
  image_url: shirt,
  height_cm: null,
  width_cm: null,
  length_cm: null,
  weight_kg: null,
  notes: "",
  status: "draft",
  version: 1,
};

async function catalogue(page: Page, photos?: string[]) {
  let cards = [
    structuredClone(baseCard),
    {
      ...structuredClone(baseCard),
      id: "card-2",
      sku: "TSH-002",
      title: "Футболка Relaxed Fit",
      price: "649.00",
      status: "confirmed",
    },
  ];
  if (photos) {
    cards[0].image_url = photos[0];
    cards[0].image_urls = photos;
  }
  await page.route("**/api/v1/auth/me", (route) =>
    route.fulfill({
      json: {
        user: {
          id: "grid-owner",
          email: "owner@example.com",
          name: "Ірина",
          is_guest: false,
          onboarded: true,
          expires_at: null,
        },
        workspaces: [
          {
            id: "grid-ui",
            name: "Everyday Studio",
            account_type: "Company",
            plan: "STANDARD",
            mcp_enabled: false,
            product_count: 2,
          },
        ],
      },
    }),
  );
  await page.route("**/api/v1/workspaces/grid-ui/products?*", (route) =>
    route.fulfill({ json: { items: cards, total: cards.length } }),
  );
  await page.route("**/api/v1/workspaces/grid-ui/products/confirm", (route) =>
    route.fulfill({ json: { confirmed: 1 } }),
  );
  await page.route("**/api/v1/workspaces/grid-ui/connections", (route) =>
    route.fulfill({
      json: {
        items: [
          { destination: "google_sheets", configured: true },
          { destination: "prom", configured: true },
        ],
        service_account_email: "sheets@example.iam.gserviceaccount.com",
      },
    }),
  );
  await page.goto("/#products");
  await expect(page.getByLabel("Назва TSH-001", { exact: true })).toBeVisible();
  if ((page.viewportSize()?.width ?? 1440) < 768)
    await page.getByRole("button", { name: "Закрити мобільне попередження", exact: true }).click();
  return {
    update: (card: Card) => {
      cards = cards.map((item) => (item.id === card.id ? card : item));
    },
  };
}

test("inline drafts survive another cell's save; invalid values block export; hotkey waits for saving", async ({
  page,
}) => {
  const data = await catalogue(page);
  let card = structuredClone(baseCard);
  const writes: Record<string, unknown>[] = [];
  let releaseTitle!: () => void;
  let releasePrice!: () => void;
  const titleGate = new Promise<void>((resolve) => {
    releaseTitle = resolve;
  });
  const priceGate = new Promise<void>((resolve) => {
    releasePrice = resolve;
  });
  await page.route(
    "**/api/v1/workspaces/grid-ui/products/card-1",
    async (route) => {
      const body = route.request().postDataJSON();
      writes.push(body);
      if (writes.length === 1) await titleGate;
      if (body.price === "599.95") await priceGate;
      card = { ...card, ...body, version: card.version + 1 };
      data.update(card);
      await route.fulfill({ json: card });
    },
  );
  const title = page.getByLabel("Назва TSH-001", { exact: true });
  const description = page.getByLabel("Опис TSH-001", { exact: true });
  const price = page.getByLabel("Ціна TSH-001", { exact: true });
  await title.fill("Футболка Everyday Cotton · оновлено");
  await title.press("Tab");
  await expect(title).toHaveAttribute("aria-busy", "true");
  await description.fill("Опис, який редагується під час збереження назви.");
  releaseTitle();
  await expect(title).toHaveAttribute("aria-busy", "false");
  await expect(description).toHaveValue(
    "Опис, який редагується під час збереження назви.",
  );
  await expect(description).toHaveClass(/dirty/);
  await description.press("Tab");
  await expect(description).not.toHaveClass(/dirty/);
  expect(writes.map((body) => body.version)).toEqual([1, 2]);
  await page.getByLabel("Вибрати TSH-001", { exact: true }).check();
  await expect(page.getByLabel("Вибрати всі товари на сторінці")).toBeChecked({
    indeterminate: true,
  });
  await price.fill("-1");
  await price.press("Tab");
  await expect(price).toHaveAttribute("aria-invalid", "true");
  await page.reload();
  await expect(price).toHaveValue("-1");
  await expect(price).toHaveClass(/dirty/);
  await page.getByLabel("Вибрати TSH-001", { exact: true }).check();
  await page.keyboard.press("Control+Enter");
  await expect(
    page.getByText("Спочатку виправте незбережені зміни в комірках", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await price.focus();
  await price.press("Escape");
  await expect(price).toHaveValue("499.00");
  expect(writes).toHaveLength(2);
  await price.fill("599,95");
  await price.press("Control+Enter");
  await expect(price).toHaveAttribute("aria-busy", "true");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  releasePrice();
  await expect(
    page.getByRole("dialog", { name: "Експорт товарів" }),
  ).toBeVisible();
  expect(writes.at(-1)?.version).toBe(3);
  await page.keyboard.press("Escape");
  await expect(price).toHaveValue("599.95");
});

test("two-second preview cancels on leave, Escape and scrolling; theme survives reload", async ({
  page,
}) => {
  await catalogue(page);
  const row = page
    .getByRole("row")
    .filter({ has: page.getByLabel("Назва TSH-001", { exact: true }) });
  await row.hover();
  await page.waitForTimeout(1100);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.getByRole("heading", { name: /Каталог товарів/ }).hover();
  await page.waitForTimeout(1050);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await row.hover();
  await page.waitForTimeout(1400);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await expect(page.getByRole("tooltip")).toBeVisible({ timeout: 1600 });
  await expect(page.getByRole("tooltip")).toContainText("499.00 UAH");
  await expect(page.getByRole("tooltip").getByRole("img")).toBeVisible();
  const photo = await page.getByRole("tooltip").getByRole("img").boundingBox();
  const frame = await page
    .getByRole("tooltip")
    .locator(".preview-image")
    .boundingBox();
  expect(photo!.height).toBeLessThanOrEqual(frame!.height);
  await page.screenshot({
    path: artifact("phase3-catalog-light.png"),
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.getByRole("button", { name: "Увімкнути темну тему" }).click();
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(
    page.getByRole("button", { name: "Увімкнути світлу тему" }),
  ).toBeVisible();
  await page.screenshot({
    path: artifact("phase3-catalog-dark.png"),
    fullPage: true,
  });
  await row.hover();
  await expect(page.getByRole("tooltip")).toBeVisible({ timeout: 3000 });
  await page
    .locator(".overflow-x-auto")
    .evaluate((element) => element.dispatchEvent(new Event("scroll")));
  await expect(page.getByRole("tooltip")).toHaveCount(0);
});

test("multi-photo preview keeps the two-second delay and allows pointer and keyboard carousel navigation", async ({
  page,
}) => {
  const second = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="220"><rect width="300" height="220" fill="#b3e3d4"/></svg>')}`;
  await catalogue(page, [shirt, shirt, second]);
  const row = page
    .getByRole("row")
    .filter({ has: page.getByLabel("Назва TSH-001", { exact: true }) });
  const gallery = page.getByRole("region", {
    name: "Перегляд товару TSH-001",
    exact: true,
  });
  await row.hover();
  await page.waitForTimeout(1400);
  await expect(gallery).toHaveCount(0);
  await expect(gallery).toBeVisible({ timeout: 1500 });
  await expect(gallery).toContainText("Фото 1 з 2");
  await gallery.hover();
  await gallery.getByRole("button", { name: "Наступне фото" }).click();
  await expect(gallery).toContainText("Фото 2 з 2");
  await expect(gallery.getByRole("img")).toHaveAttribute("src", second);
  await gallery
    .getByRole("button", { name: "Наступне фото" })
    .press("ArrowRight");
  await expect(gallery).toContainText("Фото 1 з 2");
  await gallery.getByRole("button", { name: "Попереднє фото" }).click();
  await expect(gallery).toContainText("Фото 2 з 2");
  await expect
    .poll(() =>
      gallery
        .getByRole("img")
        .evaluate(
          (node: HTMLImageElement) => node.complete && node.naturalWidth > 0,
        ),
    )
    .toBe(true);
  await page.screenshot({
    path: artifact("phase3-photo-carousel.png"),
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await expect(gallery).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Переглянути фото TSH-001", exact: true }),
  ).toBeFocused();
  await page.waitForTimeout(2100);
  await expect(gallery).toHaveCount(0);
});

test("explicit photo preview works on mobile and broken photos do not block the next slide", async ({
  page,
}) => {
  const broken = "https://images.example.invalid/missing.jpg";
  await page.route(broken, (route) => route.fulfill({ status: 404 }));
  await page.setViewportSize({ width: 390, height: 844 });
  await catalogue(page, [shirt, broken]);
  const trigger = page.getByRole("button", {
    name: "Переглянути фото TSH-001",
    exact: true,
  });
  await trigger.click();
  const gallery = page.getByRole("region", {
    name: "Перегляд товару TSH-001",
    exact: true,
  });
  await expect(gallery).toBeVisible();
  await expect(
    gallery.getByRole("button", { name: "Наступне фото" }),
  ).toBeFocused();
  await gallery.getByRole("button", { name: "Наступне фото" }).click();
  await expect(gallery.getByLabel("Фото відсутнє")).toBeVisible();
  await gallery.getByRole("button", { name: "Наступне фото" }).click();
  await expect(gallery.getByRole("img")).toHaveAttribute("src", shirt);
  const box = await gallery.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  await page.screenshot({
    path: artifact("phase3-photo-carousel-mobile.png"),
    fullPage: false,
  });
  await gallery.getByRole("button", { name: "Закрити перегляд фото" }).click();
  await expect(gallery).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("partial export continues other channels and retries only failed files", async ({
  page,
}) => {
  await catalogue(page);
  let files = 0;
  const syncs: string[] = [];
  await page.route("**/api/v1/workspaces/grid-ui/export/xlsx", (route) => {
    files++;
    return files === 1
      ? route.fulfill({
          status: 503,
          json: { message: "Тимчасова помилка файлу" },
        })
      : route.fulfill({
          contentType:
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          body: "mock workbook",
        });
  });
  await page.route("**/api/v1/workspaces/grid-ui/sync", (route) => {
    const destination = route.request().postDataJSON().destinations[0];
    syncs.push(destination);
    return route.fulfill({
      json: {
        [destination]: {
          status: destination === "prom" ? "pending" : "success",
          message: destination === "prom" ? "Імпорт прийнято" : "Рядки додано",
          run_id: "run-1",
          import_id: destination === "prom" ? "123" : undefined,
        },
      },
    });
  });
  await page.route(
    "**/api/v1/workspaces/grid-ui/sync/run-1/prom/status",
    (route) =>
      route.fulfill({
        json: {
          status: "success",
          message: "Імпорт завершено",
          run_id: "run-1",
        },
      }),
  );
  await page.getByLabel("Вибрати TSH-001", { exact: true }).check();
  const exportButton = page.getByRole("button", { name: /^Експорт/ });
  await exportButton.click();
  const drawer = page.getByRole("dialog", { name: "Експорт товарів" });
  await page.keyboard.press("Shift+Tab");
  await expect(
    drawer.getByRole("button", { name: "Підтвердити й почати синхронізацію" }),
  ).toBeFocused();
  await drawer.getByRole("checkbox", { name: /Google Sheets/ }).check();
  await drawer.getByRole("checkbox", { name: /Prom.ua/ }).check();
  await drawer
    .getByRole("button", { name: "Підтвердити й почати синхронізацію" })
    .click();
  await expect(page.getByTestId("export-result-excel")).toContainText(
    "Тимчасова помилка файлу",
  );
  await expect(page.getByTestId("export-result-google_sheets")).toContainText(
    "Рядки додано",
  );
  await expect(page.getByTestId("export-result-prom")).toContainText(
    "Імпорт прийнято",
  );
  expect(syncs).toEqual(["google_sheets", "prom"]);
  await page.screenshot({
    path: artifact("phase3-export-partial.png"),
    fullPage: true,
  });
  const file = page.waitForEvent("download");
  await drawer
    .getByRole("button", { name: "Повторити невдалі операції" })
    .click();
  expect((await file).suggestedFilename()).toBe("SKU-PRIM-Products.xlsx");
  await expect(page.getByTestId("export-result-excel")).toContainText(
    "Файл завантажено",
  );
  expect(files).toBe(2);
  expect(syncs).toHaveLength(2);
  await drawer
    .getByRole("button", { name: "Перевірити результат імпорту" })
    .click();
  await expect(page.getByTestId("export-result-prom")).toContainText(
    "Імпорт завершено",
  );
  await page.keyboard.press("Escape");
  await expect(exportButton).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await exportButton.click();
  await page.screenshot({
    path: artifact("phase3-export-mobile.png"),
    fullPage: true,
  });
  const bounds = await drawer.boundingBox();
  expect(bounds?.width).toBeLessThanOrEqual(390);
});

test("unknown remote delivery is not retried when another channel is added", async ({
  page,
}) => {
  await catalogue(page);
  let syncs = 0;
  await page.route("**/api/v1/workspaces/grid-ui/sync", (route) => {
    syncs++;
    return route.abort("connectionreset");
  });
  await page.route("**/api/v1/workspaces/grid-ui/export/csv", (route) =>
    route.fulfill({ contentType: "text/csv", body: "SKU,Title\nTSH-001,Test" }),
  );
  await page.getByLabel("Вибрати TSH-001", { exact: true }).check();
  await page.keyboard.press("Meta+Enter");
  const drawer = page.getByRole("dialog", { name: "Експорт товарів" });
  await drawer.getByRole("checkbox", { name: /Excel/ }).uncheck();
  await drawer.getByRole("checkbox", { name: /Google Sheets/ }).check();
  await drawer
    .getByRole("button", { name: "Підтвердити й почати синхронізацію" })
    .click();
  await expect(page.getByTestId("export-result-google_sheets")).toContainText(
    "Результат доставки невідомий",
  );
  await expect(
    drawer.getByRole("checkbox", { name: /Google Sheets/ }),
  ).toBeDisabled();
  await drawer.getByRole("checkbox", { name: /CSV/ }).check();
  const file = page.waitForEvent("download");
  await drawer
    .getByRole("button", { name: "Підтвердити й почати синхронізацію" })
    .click();
  await file;
  await expect(page.getByTestId("export-result-csv")).toContainText(
    "Файл завантажено",
  );
  expect(syncs).toBe(1);
  await expect(page.getByTestId("export-result-google_sheets")).toContainText(
    "Результат доставки невідомий",
  );
});

test("connection failure has a recovery action instead of a misleading login screen", async ({
  page,
}) => {
  let attempts = 0;
  await page.route("**/api/v1/auth/me", (route) => {
    attempts++;
    return attempts === 1
      ? route.abort("connectionrefused")
      : route.fulfill({ status: 401, json: { message: "Увійдіть" } });
  });
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText(
    "Немає зв’язку із сервером",
  );
  await page.getByRole("button", { name: "Повторити підключення" }).click();
  await expect(
    page.getByRole("button", { name: "Пробний вхід" }),
  ).toBeVisible();
  expect(attempts).toBe(2);
});
