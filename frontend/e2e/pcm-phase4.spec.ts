import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { artifact } from "./artifacts";

async function register(page: Page) {
  const password = "PCM-PhaseFour-test!";
  const response = await page.request.post("/api/auth/register", {
    headers: { "X-Forwarded-For": "198.51.100.44" },
    data: {
      email: `phase4-${randomUUID()}@example.com`,
      password,
      confirm_password: password,
      full_name: "PCM Omnichannel",
      account_type: "Company",
      workspace_name: "Omnichannel PCM",
    },
  });
  expect(response.status()).toBe(201);
  await page.request.post("/api/v1/auth/onboarding/complete");
  const identity = await response.json();
  return { identity, base: `/api/v1/workspaces/${identity.workspaces[0].id}` };
}

test("real hourly feed publishes reviewed cards, downloads XML and revokes old link", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const { base } = await register(page);
  const created = await page.request.post(base + "/products", {
    data: {
      sku: "XML-0001",
      title: "Товар для XML",
      description: "Перевірений опис.",
      price: "99.00",
      category: "Тестова категорія",
      marketplaces: { prom: true },
      attributes: { in_stock: true },
      image_urls: ["https://example.com/product.jpg"],
    },
  });
  const card = await created.json();
  expect(created.ok()).toBeTruthy();
  await page.request.post(base + "/products/confirm", {
    data: { card_ids: [card.id] },
  });
  await page.goto("/#settings");
  await page.getByRole("button", { name: /XML-фіди маркетплейсів/ }).click();
  await page
    .getByRole("button", { name: "Створити XML-фід", exact: true })
    .click();
  await expect(page.getByText("Доступний", { exact: true })).toBeVisible({
    timeout: 15000,
  });
  await expect(
    page.getByText("У фіді: 1 · Потребують уваги: 0", { exact: true }),
  ).toBeVisible();
  const input = page.getByLabel("Посилання XML Prom.ua", { exact: true });
  const oldUrl = await input.inputValue();
  const xml = await page.request.get(oldUrl);
  expect(xml.status()).toBe(200);
  expect(await xml.text()).toContain('id="XML-0001"');
  const etag = xml.headers()["etag"];
  expect(
    (
      await page.request.get(oldUrl, { headers: { "If-None-Match": etag } })
    ).status(),
  ).toBe(304);
  await page.screenshot({
    path: artifact("pcm-phase4-feeds-light.png"),
    fullPage: true,
  });
  page.once("dialog", (dialog) => dialog.accept());
  await page
    .getByRole("button", { name: "Замінити посилання", exact: true })
    .click();
  await expect(input).not.toHaveValue(oldUrl);
  expect((await page.request.get(oldUrl)).status()).toBe(404);
  expect((await page.request.get(await input.inputValue())).status()).toBe(503);
  await page.getByRole("button", { name: "Вимкнути фід", exact: true }).click();
  await expect(page.getByText("Вимкнено", { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("Prom reverse import restores background progress and supports cancellation", async ({
  page,
}) => {
  await register(page);
  let job: any = null;
  let starts = 0;
  await page.route("**/api/v1/workspaces/*/prom/imports**", async (route) => {
    const request = route.request();
    if (request.method() === "POST" && request.url().endsWith("/imports")) {
      starts++;
      job = {
        id: "a".repeat(32),
        request_key: request.postDataJSON().request_key,
        status: "fetching",
        scanned: 100,
        created: 90,
        skipped: 8,
        errors: 2,
        pages: 1,
        message: "Отримуємо наступну сторінку Prom…",
        next_attempt: new Date().toISOString(),
      };
    }
    if (request.url().endsWith("/cancel"))
      job = {
        ...job,
        status: "cancelled",
        message: "Імпорт зупинено. Уже створені товари збережено",
      };
    await route.fulfill({
      status: request.method() === "POST" ? 202 : 200,
      json: request.method() === "GET" ? { items: job ? [job] : [] } : job,
    });
  });
  await page.goto("/#products");
  await page
    .getByRole("button", { name: "Імпорт із Prom.ua", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Отримати товари з Prom", exact: true })
    .click();
  await expect(
    page.getByText("Отримуємо каталог", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Зупинити імпорт", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.reload();
  await page
    .getByRole("button", { name: "Імпорт із Prom.ua", exact: true })
    .click();
  await expect(
    page.getByText("Отримуємо каталог", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Зупинити імпорт", exact: true })
    .click();
  await expect(
    page.getByText("Імпорт зупинено", { exact: true }),
  ).toBeVisible();
  expect(starts).toBe(1);
});

test("lost import start response recovers existing receipt without a second POST", async ({
  page,
}) => {
  await register(page);
  let job: any = null;
  let starts = 0;
  await page.route("**/api/v1/workspaces/*/prom/imports**", async (route) => {
    if (route.request().method() === "POST") {
      starts++;
      job = {
        id: "b".repeat(32),
        request_key: route.request().postDataJSON().request_key,
        status: "completed",
        scanned: 5,
        created: 5,
        skipped: 0,
        errors: 0,
        pages: 1,
        message: "Імпорт завершено",
        next_attempt: new Date().toISOString(),
      };
      return route.abort("failed");
    }
    await route.fulfill({ json: { items: job ? [job] : [] } });
  });
  await page.goto("/#products");
  await page
    .getByRole("button", { name: "Імпорт із Prom.ua", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Отримати товари з Prom", exact: true })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "Імпорт завершено" }),
  ).toBeVisible({ timeout: 6000 });
  expect(starts).toBe(1);
});

test("mobile feed controls fit dark theme and guests cannot start Prom import", async ({
  page,
}) => {
  await register(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#settings");
  await page
    .getByRole("button", { name: "Закрити мобільне попередження", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Увімкнути темну тему", exact: true })
    .click();
  await page.getByRole("button", { name: /XML-фіди маркетплейсів/ }).click();
  await expect(
    page.getByRole("button", { name: "Створити XML-фід", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: artifact("pcm-phase4-feeds-mobile-dark.png"),
    fullPage: true,
  });
  await page.request.post("/api/v1/auth/logout");
  await page.goto("/");
  await page.getByRole("button", { name: "Пробний вхід", exact: true }).click();
  await page
    .getByRole("button", {
      name: "Ознайомився, перейти до каталогу",
      exact: true,
    })
    .click();
  await expect(
    page.getByRole("button", { name: "Імпорт із Prom.ua", exact: true }),
  ).toBeDisabled();
});
