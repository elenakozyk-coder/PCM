import { expect, test, type Page } from "@playwright/test";
import { artifact } from "./artifacts";

async function session(page: Page) {
  await page.route("**/api/v1/auth/me", (route) =>
    route.fulfill({
      json: {
        user: {
          id: "boss",
          name: "Власник",
          email: "boss@example.com",
          is_guest: false,
          onboarded: true,
          expires_at: null,
        },
        workspaces: [
          {
            id: "payment-ui",
            name: "PCM Commerce",
            account_type: "Company",
            plan: "STANDARD",
            product_count: 42,
            role: "boss",
            mcp_enabled: false,
          },
        ],
      },
    }),
  );
  await page.route("**/api/v1/workspaces/payment-ui/subscription", (route) =>
    route.fulfill({
      json: {
        plan: "STANDARD",
        mcp_enabled: false,
        used: 42,
        sku_limit: 12000,
        sku_remaining: 11958,
        utilization_percent: 0.4,
        managers_used: 1,
        managers_limit: 3,
        monthly_price: 29,
        currency: "EUR",
        billing_interval: "month",
        billing_mode: "monobank",
        payment_connected: true,
        paid_access: true,
        can_manage: true,
        readonly_reason: null,
      },
    }),
  );
  await page.route(
    "**/api/v1/workspaces/payment-ui/subscription/history",
    (route) => route.fulfill({ json: [] }),
  );
}

const offers = [
  {
    sku: "plan_LITE",
    label: "PCM LITE",
    unit_amount: 100000,
    interval: "month",
    currency: "uah",
    details: "5 000 SKU · 100 AI-квитків/міс.",
  },
  {
    sku: "plan_STANDARD",
    label: "PCM STANDARD",
    unit_amount: 150000,
    interval: "month",
    currency: "uah",
    details: "12 000 SKU · 500 AI-квитків/міс.",
  },
  {
    sku: "plan_PRO",
    label: "PCM PRO",
    unit_amount: 200000,
    interval: "month",
    currency: "uah",
    details: "30 000 SKU · 1000 AI-квитків/міс.",
  },
  {
    sku: "tickets_100",
    label: "100 AI-квитків",
    unit_amount: 70000,
    interval: null,
    currency: "uah",
  },
  {
    sku: "tickets_500",
    label: "500 AI-квитків",
    unit_amount: null,
    interval: null,
    currency: "uah",
  },
  {
    sku: "seat_manager",
    label: "Додаткове місце manager",
    unit_amount: 50000,
    interval: "month",
    currency: "uah",
  },
];

test("checkout confirmation uses server catalogue, preserves request key on timeout, and cancels renewal explicitly", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await session(page);
  let canceled = false;
  const writes: Record<string, unknown>[] = [];
  await page.route("**/api/v1/workspaces/payment-ui/billing", (route) =>
    route.fulfill({
      json: {
        enabled: true,
        ready: true,
        test_mode: true,
        recurring_enabled: true,
        paid_access: true,
        catalogue: offers,
        orders: [],
        contracts: [
          {
            id: "sub_existing",
            sku: "plan_STANDARD",
            quantity: 1,
            status: "active",
            paid_until: "2026-12-01T00:00:00Z",
            cancel_at_period_end: canceled,
          },
        ],
      },
    }),
  );
  await page.route(
    "**/api/v1/workspaces/payment-ui/billing/checkout",
    async (route) => {
      writes.push(route.request().postDataJSON());
      if (writes.length === 1)
        await route.fulfill({
          status: 502,
          json: {
            status: "error",
            code: 502,
            message: "Тимчасова помилка платіжного сервісу",
          },
        });
      else
        await route.fulfill({
          status: 201,
          json: {
            id: "a".repeat(32),
            sku: "tickets_100",
            quantity: 1,
            status: "open",
            checkout_url: null,
          },
        });
    },
  );
  await page.route(
    "**/api/v1/workspaces/payment-ui/billing/contracts/sub_existing/cancel",
    (route) => {
      canceled = true;
      return route.fulfill({ json: { message: "Автопоновлення вимкнено" } });
    },
  );
  await page.goto("/#billing");
  await expect(
    page.getByRole("heading", { name: "Оплата та підписки" }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("article", { name: "PCM PRO", exact: true })
      .getByRole("button"),
  ).toBeDisabled();
  await expect(
    page
      .getByRole("article", { name: "500 AI-квитків", exact: true })
      .getByRole("button"),
  ).toBeDisabled();
  await page
    .getByRole("article", { name: "100 AI-квитків", exact: true })
    .getByRole("button")
    .click();
  const modal = page.getByRole("dialog", {
    name: "Підтвердьте перехід до Monobank",
  });
  await expect(modal).toContainText("Разова оплата");
  expect(writes).toHaveLength(0);
  await modal
    .getByRole("button", { name: "Відкрити Monobank Checkout" })
    .click();
  await expect(
    page.getByText("Тимчасова помилка платіжного сервісу"),
  ).toBeVisible();
  await modal
    .getByRole("button", { name: "Відкрити Monobank Checkout" })
    .click();
  await expect(modal).not.toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[0]).toEqual(writes[1]);
  expect(writes[0]).toMatchObject({ sku: "tickets_100", quantity: 1 });
  expect(writes[0]).not.toHaveProperty("amount_minor");
  await page
    .getByRole("button", { name: "Вимкнути автопоновлення", exact: true })
    .click();
  const cancel = page.getByRole("dialog", { name: "Вимкнути автопоновлення?" });
  await expect(cancel).toContainText("оплаченого");
  await cancel.getByRole("button", { name: "Підтвердити скасування" }).click();
  await expect(cancel).not.toBeVisible();
  await expect(page.getByText(/active · Оплачено до/)).toContainText(
    "Автопоновлення вимкнено",
  );
  await page.screenshot({
    path: artifact("pcm-phase5-checkout.png"),
    fullPage: true,
  });
  expect(errors).toEqual([]);
});

test("unconfigured Monobank shows a truthful disabled state and no payment requests", async ({
  page,
}) => {
  await session(page);
  let posts = 0;
  await page.route("**/api/v1/workspaces/payment-ui/billing", (route) =>
    route.fulfill({
      json: {
        enabled: true,
        ready: false,
        test_mode: true,
        recurring_enabled: true,
        paid_access: false,
        catalogue: offers,
        contracts: [],
        orders: [],
      },
    }),
  );
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/billing/"))
      posts++;
  });
  await page.goto("/?checkout=" + "f".repeat(32) + "#billing");
  await expect(
    page.getByText(
      "Платіжний сервіс ще не налаштовано адміністратором. Оплата недоступна.",
    ),
  ).toBeVisible();
  const buttons = page.getByRole("button", { name: "Перейти до оплати" });
  for (const button of await buttons.all()) await expect(button).toBeDisabled();
  await expect(
    page.getByText("Для роботи з каталогом оплатіть основний тариф", {
      exact: false,
    }),
  ).toBeVisible();
  expect(posts).toBe(0);
});

test("an unpaid hosted checkout can be abandoned from its order and fits a mobile screen", async ({
  page,
}) => {
  await session(page);
  let abandoned = false;
  let posts = 0;
  const id = "b".repeat(32);
  await page.route("**/api/v1/workspaces/payment-ui/billing", (route) =>
    route.fulfill({
      json: {
        enabled: true,
        ready: true,
        test_mode: true,
        recurring_enabled: true,
        paid_access: false,
        catalogue: offers,
        contracts: [],
        orders: [
          {
            id,
            sku: "plan_STANDARD",
            quantity: 1,
            status: abandoned ? "cancelled" : "open",
            amount_minor: 150000,
            currency: "uah",
            checkout_url: abandoned ? null : "https://pay.mbnk.biz/test-order",
            created_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 3600000).toISOString(),
          },
        ],
      },
    }),
  );
  await page.route(
    `**/api/v1/workspaces/payment-ui/billing/orders/${id}/abandon`,
    (route) => {
      posts++;
      abandoned = true;
      return route.fulfill({ json: { status: "cancelled" } });
    },
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem("mobile-warning-dismissed", "true");
  });
  await page.goto("/#billing");
  const mobileWarning = page.getByRole("button", {
    name: /Зрозуміло|Продовжити/,
  });
  if (await mobileWarning.count()) await mobileWarning.first().click();
  await page
    .getByRole("button", { name: "Скасувати неоплачене замовлення" })
    .click();
  await expect(
    page.getByRole("link", { name: "Продовжити оплату" }),
  ).not.toBeVisible();
  expect(posts).toBe(1);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: artifact("pcm-phase5-monobank-mobile.png"),
    fullPage: true,
  });
});
