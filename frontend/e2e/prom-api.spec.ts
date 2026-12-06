import { expect, test, type Page } from "@playwright/test";
import { artifact } from "./artifacts";

const base = "**/api/v1/workspaces/prom-ui";
const token = "test-ui-prom-token-not-real";
const cards = [1, 2].map((number) => ({
  id: `card-${number}`,
  workspace_id: "prom-ui",
  sku: `SKU-00${number}`,
  barcode: "",
  title: `Товар ${number}`,
  description: "Опис товару.\n\nДругий абзац.",
  price: "499.95",
  currency: "UAH",
  category: "Товари",
  attributes: {},
  image_urls: [],
  image_url: null,
  height_cm: null,
  width_cm: null,
  length_cm: null,
  weight_kg: null,
  notes: "",
  status: "confirmed",
  version: 2,
}));
const item = (
  number: number,
  status = "success",
  message = "Назву, опис і ціну оновлено через Prom API",
) => ({
  card_id: `card-${number}`,
  sku: `SKU-00${number}`,
  status,
  message,
  prom_product_id: String(100 + number),
  http_status: null,
  retry_after: null,
});

async function setup(page: Page, initiallyConfigured = false, guest = false) {
  let configured = initiallyConfigured;
  const saved: unknown[] = [];
  const confirmed: string[][] = [];
  await page.route("**/api/v1/auth/me", (route) =>
    route.fulfill({
      json: {
        user: {
          id: "prom-owner",
          email: "owner@example.com",
          name: "Ірина",
          is_guest: guest,
          onboarded: true,
          expires_at: "2099-01-01T00:00:00Z",
        },
        workspaces: [
          {
            id: "prom-ui",
            name: "Direct API Studio",
            account_type: "Company",
            plan: "STANDARD",
            mcp_enabled: false,
            product_count: 2,
          },
        ],
      },
    }),
  );
  await page.route(base + "/products?*", (route) =>
    route.fulfill({ json: { items: cards, total: 2 } }),
  );
  await page.route(base + "/products/confirm", (route) => {
    confirmed.push(route.request().postDataJSON().card_ids);
    return route.fulfill({ json: { confirmed: confirmed.at(-1)!.length } });
  });
  await page.route(base + "/connections", (route) =>
    route.fulfill({
      json: {
        items: [{ destination: "prom", configured }],
        service_account_email: null,
      },
    }),
  );
  await page.route(base + "/team", (route) =>
    route.fulfill({
      json: {
        role: "boss",
        used: { boss: 1, manager: 0, worker: 0 },
        limits: { boss: 1, manager: 3, worker: 5 },
        pending: { manager: 0, worker: 0 },
        ai_tickets_monthly: null,
        extra_seats: { manager: 0, worker: 0 },
        members: [],
        invitations: [],
        seat_requests: [],
      },
    }),
  );
  await page.route(base + "/prom/connection", (route) => {
    if (route.request().method() === "PUT") {
      saved.push(route.request().postDataJSON());
      configured = true;
      return route.fulfill({ json: { configured: true } });
    }
    return route.fulfill({
      json: {
        configured,
        can_manage: true,
        supported_fields: ["name", "description", "price"],
        unchanged_fields: ["sku", "images"],
        can_create_products: false,
      },
    });
  });
  await page.route(base + "/prom/preview", (route) =>
    route.fulfill({
      json: {
        items: cards
          .filter((card) =>
            route.request().postDataJSON().card_ids.includes(card.id),
          )
          .map((card) => ({
            card_id: card.id,
            sku: card.sku,
            title: card.title,
            prom_product_id: null,
          })),
      },
    }),
  );
  await page.goto("/#products");
  await expect(page.getByLabel("Назва SKU-001", { exact: true })).toBeVisible();
  return { saved, confirmed };
}

async function open(page: Page, both = true) {
  await page.getByLabel("Вибрати SKU-001", { exact: true }).check();
  if (both) await page.getByLabel("Вибрати SKU-002", { exact: true }).check();
  await page.getByRole("button", { name: /^Експорт/ }).click();
  const drawer = page.getByRole("dialog", { name: "Експорт товарів" });
  await drawer.getByRole("button", { name: /Prom.ua API Sync/ }).click();
  await expect(
    drawer.getByLabel("ID Prom для SKU-001", { exact: true }),
  ).toBeVisible();
  return drawer;
}

test("save a masked token, push JSON, show partial results and retry only rejected SKUs", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const state = await setup(page);
  const syncs: {
    card_ids: string[];
    request_key: string;
    prom_ids: Record<string, string>;
  }[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(base + "/prom/sync", async (route) => {
    syncs.push(route.request().postDataJSON());
    if (syncs.length === 1) {
      await gate;
      return route.fulfill({
        json: {
          run_id: "run-1",
          status: "partial",
          items: [
            item(1),
            item(2, "error", "Ціна товару не пройшла перевірку Prom"),
          ],
        },
      });
    }
    return route.fulfill({
      json: { run_id: "run-2", status: "success", items: [item(2)] },
    });
  });
  const drawer = await open(page);
  const input = drawer.getByLabel("API-токен Prom.ua", { exact: true });
  await expect(input).toHaveAttribute("type", "password");
  await input.fill(token);
  await drawer
    .getByRole("button", { name: "Зберегти токен", exact: true })
    .click();
  await expect(input).toHaveValue("");
  expect(state.saved).toEqual([{ prom_api_token: token }]);
  await drawer.getByLabel("ID Prom для SKU-001", { exact: true }).fill("101");
  await drawer
    .getByRole("button", { name: "Push to Prom.ua", exact: true })
    .click();
  await expect.poll(() => syncs.length).toBe(1);
  await expect(
    drawer.getByRole("button", { name: "Закрити експорт" }),
  ).toBeDisabled();
  await expect(
    drawer.getByRole("button", { name: /Синхронізація…/ }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeVisible();
  release();
  await expect(drawer.getByTestId("prom-api-result-card-1")).toContainText(
    "Готово",
  );
  await expect(drawer.getByTestId("prom-api-result-card-2")).toContainText(
    "Ціна товару не пройшла перевірку Prom",
  );
  expect(syncs[0].card_ids).toEqual(["card-1", "card-2"]);
  expect(syncs[0].prom_ids).toEqual({ "card-1": "101" });
  await drawer.getByTestId("prom-api-result-card-2").scrollIntoViewIfNeeded();
  await page.screenshot({
    path: artifact("prom-api-partial.png"),
    animations: "disabled",
  });
  await drawer
    .getByRole("button", { name: "Повторити помилкові SKU", exact: true })
    .click();
  await expect(drawer.getByTestId("prom-api-result-card-2")).toContainText(
    "Готово",
  );
  expect(syncs[1].card_ids).toEqual(["card-2"]);
  expect(syncs[1].request_key).not.toBe(syncs[0].request_key);
  expect(state.confirmed).toEqual([["card-1", "card-2"], ["card-2"]]);
  expect(
    await page.evaluate(
      (token) => JSON.stringify(Object.entries(localStorage)).includes(token),
      token,
    ),
  ).toBe(false);
  expect(errors).toEqual([]);
});

test("lost response recovers the stored receipt without a second push and survives section collapse", async ({
  page,
}) => {
  await setup(page, true);
  let writes = 0,
    checks = 0;
  let key = "";
  await page.route(base + "/prom/sync", (route) => {
    writes++;
    key = route.request().postDataJSON().request_key;
    return route.abort("connectionfailed");
  });
  await page.route(base + "/prom/sync/*", (route) => {
    checks++;
    expect(route.request().method()).toBe("GET");
    expect(route.request().url()).toContain(key);
    return route.fulfill({
      json: { run_id: "run-1", status: "success", items: [item(1)] },
    });
  });
  const drawer = await open(page, false);
  await drawer
    .getByRole("button", { name: "Push to Prom.ua", exact: true })
    .click();
  await expect(drawer.getByRole("alert")).toContainText(
    "Перевірте результат без повторного надсилання",
  );
  await drawer.getByRole("button", { name: /Prom.ua API Sync/ }).click();
  await drawer.getByRole("button", { name: /Prom.ua API Sync/ }).click();
  await expect(
    drawer.getByRole("button", { name: "Push to Prom.ua", exact: true }),
  ).toBeDisabled();
  await drawer
    .getByRole("button", { name: "Перевірити результат Prom API", exact: true })
    .click();
  await expect(drawer.getByTestId("prom-api-result-card-1")).toContainText(
    "Готово",
  );
  expect(writes).toBe(1);
  expect(checks).toBe(1);
});

test("settings save and test a token without exporting; read failures show the exact error", async ({
  page,
}) => {
  const state = await setup(page);
  let tests = 0;
  await page.route(base + "/prom/connection/test", (route) => {
    tests++;
    return tests === 1
      ? route.fulfill({
          json: {
            status: "success",
            message: "Prom підтвердив доступ до списку товарів",
          },
        })
      : route.fulfill({
          status: 502,
          json: {
            status: "error",
            code: 502,
            message: "Invalid authorization token",
          },
        });
  });
  await page
    .getByRole("navigation", { name: "Основна навігація" })
    .getByRole("button", { name: "Налаштування", exact: true })
    .click();
  const settings = page.getByRole("region", {
    name: "Підключення Prom.ua API",
  });
  await settings.getByLabel("API-токен Prom.ua", { exact: true }).fill(token);
  await settings
    .getByRole("button", { name: "Зберегти токен", exact: true })
    .click();
  await expect(
    settings.getByLabel("API-токен Prom.ua", { exact: true }),
  ).toHaveValue("");
  await settings
    .getByRole("button", { name: "Перевірити підключення", exact: true })
    .click();
  await expect(
    page.getByText("Prom підтвердив доступ до списку товарів", { exact: true }),
  ).toBeVisible();
  await settings
    .getByRole("button", { name: "Перевірити підключення", exact: true })
    .click();
  await expect(settings.getByRole("alert")).toHaveText(
    "Invalid authorization token",
  );
  expect(state.saved).toHaveLength(1);
  expect(state.confirmed).toHaveLength(0);
});

test("guest cannot save credentials or push; mobile direct API section fits the drawer", async ({
  page,
}) => {
  await setup(page, false, true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Закрити мобільне попередження", exact: true }).click();
  await page.getByLabel("Вибрати SKU-001", { exact: true }).check();
  await page.getByRole("button", { name: /^Експорт/ }).click();
  const drawer = page.getByRole("dialog", { name: "Експорт товарів" });
  await drawer.getByRole("button", { name: /Prom.ua API Sync/ }).click();
  await expect(
    drawer.getByText(
      "Для збереження токена та зовнішньої синхронізації потрібен зареєстрований акаунт.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    drawer.getByRole("button", { name: "Push to Prom.ua", exact: true }),
  ).toHaveCount(0);
  expect((await drawer.boundingBox())!.width).toBeLessThanOrEqual(390);
});
