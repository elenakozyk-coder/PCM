import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

async function register(page: Page, email: string) {
  const response = await page.request.post("/api/auth/register", {
    data: {
      email,
      password: "Test-only-PCM-2026!",
      confirm_password: "Test-only-PCM-2026!",
      full_name: "PCM Test User",
      account_type: "Company",
      workspace_name: "PCM Phase One",
    },
  });
  expect(response.status()).toBe(201);
  const identity = await response.json();
  expect(
    (await page.request.post("/api/v1/auth/onboarding/complete")).status(),
  ).toBe(200);
  return identity;
}

test("real Boss invitation, Worker restrictions, promotion and seat requests", async ({
  page,
  browser,
}) => {
  const suffix = randomUUID();
  const workerEmail = `pcm-worker-${suffix}@example.com`;
  const identity = await register(page, `pcm-boss-${suffix}@example.com`);
  const workspaceId = identity.workspaces[0].id;
  await page.goto("/#settings");
  const team = page.getByRole("region", { name: "Команда та ролі" });
  await expect(team).toContainText("Boss · Власник");
  await team.getByLabel("Email запрошеного").fill(workerEmail);
  await team
    .getByRole("button", { name: "Створити запрошення", exact: true })
    .click();
  const codeInput = team.getByLabel("Код запрошення · показаний лише зараз");
  await expect(codeInput).toHaveValue(/^[A-Za-z0-9_-]{43}$/);
  const token = await codeInput.inputValue();
  await expect(team).toContainText("Зарезервовано запрошеннями: 1");

  const origin = new URL(page.url()).origin;
  const workerContext = await browser.newContext({ baseURL: origin });
  try {
    const worker = await workerContext.newPage();
    await register(worker, workerEmail);
    await worker.goto("/#settings");
    await worker.getByLabel("Код для вступу до команди").fill(token);
    await worker
      .getByRole("button", { name: "Приєднатися", exact: true })
      .click();
    await expect(
      worker.getByText("Запрошення прийнято. Оберіть простір у меню"),
    ).toBeVisible();
    await worker
      .getByLabel("Робочий простір", { exact: true })
      .selectOption(workspaceId);
    await expect(
      worker.getByRole("region", { name: "Команда та ролі" }),
    ).toContainText("Ваша роль: Worker · Працівник");
    await expect(
      worker.getByRole("button", { name: "Створити запрошення", exact: true }),
    ).toHaveCount(0);
    const base = "/api/v1/workspaces/" + workspaceId;
    const created = await worker.request.post(base + "/products", {
      data: {
        sku: "PCM-WORKER",
        title: "Товар працівника",
        description: "Опис товару",
        price: "12.50",
      },
    });
    expect(created.status()).toBe(200);
    await worker.goto("/#products");
    await expect(
      worker.getByLabel("Назва PCM-WORKER", { exact: true }),
    ).toBeVisible();
    await expect(
      worker.getByRole("button", { name: "Видалити PCM-WORKER", exact: true }),
    ).toBeDisabled();
    await expect(
      worker.getByRole("button", { name: /Експорт/ }).first(),
    ).toBeDisabled();
    await expect(
      worker.getByRole("button", { name: "Імпорт постачальника", exact: true }),
    ).toBeDisabled();
    expect(
      (
        await worker.request.post(base + "/products/confirm", {
          data: { card_ids: [(await created.json()).id] },
        })
      ).status(),
    ).toBe(403);

    await page.reload();
    await expect(team.getByLabel(`Роль ${workerEmail}`)).toHaveValue("worker");
    await team.getByLabel(`Роль ${workerEmail}`).selectOption("manager");
    await expect(
      page.getByText("Роль оновлено", { exact: true }),
    ).toBeVisible();
    await worker.reload();
    await worker.getByLabel("Вибрати всі товари на сторінці").check();
    await expect(
      worker.getByRole("button", { name: /Експорт/ }).first(),
    ).toBeEnabled();

    await team.getByLabel("Кількість", { exact: true }).fill("2");
    await team
      .getByRole("button", { name: "Зберегти заявку", exact: true })
      .click();
    await expect(team).toContainText("2 × manager · Очікує підключення оплати");
    const state = await (await page.request.get(base + "/team")).json();
    expect(state.limits.manager).toBe(1);
    await page.screenshot({
      path: resolve("../.runtime/pcm-phase1-team.png"),
      fullPage: true,
    });
  } finally {
    await workerContext.close();
  }
});

test("real product trash, restore, dynamic document preservation and immutable audit UI", async ({
  page,
}) => {
  const identity = await register(
    page,
    `pcm-trash-${randomUUID()}@example.com`,
  );
  const base = "/api/v1/workspaces/" + identity.workspaces[0].id;
  const response = await page.request.post(base + "/products", {
    data: {
      sku: "PCM-TRASH",
      title: "Товар до кошика",
      description: "Опис товару",
      price: "20.00",
      attributes: { sizes: [1, 2], nested: { waterproof: true } },
      translations: { uk: { title: "Українська назва", description: "Опис" } },
      seo_tags: ["тест"],
      marketplaces: { prom: true, allo: false },
    },
  });
  expect(response.status()).toBe(200);
  await page.goto("/#products");
  const price = page.getByLabel("Ціна PCM-TRASH", { exact: true });
  await price.fill("25.50");
  await price.press("Enter");
  await expect(price).toHaveValue("25.50");
  await expect(page.getByText("Незбережено", { exact: true })).toHaveCount(0);
  page.once("dialog", (dialog) => dialog.accept());
  await page
    .getByRole("button", { name: "Видалити PCM-TRASH", exact: true })
    .click();
  await expect(page.getByLabel("Назва PCM-TRASH", { exact: true })).toHaveCount(
    0,
  );
  await page
    .getByRole("button", { name: "Кошик та аудит", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Кошик та аудит",
    exact: true,
  });
  await expect(
    dialog.getByRole("table", { name: "Товари в кошику" }),
  ).toContainText("PCM-TRASH");
  await dialog
    .getByRole("button", { name: "Відновити PCM-TRASH", exact: true })
    .click();
  await expect(dialog).toContainText("Кошик порожній");
  await dialog.getByRole("tab", { name: "Аудит змін", exact: true }).click();
  await expect(dialog.getByText("Відновлення", { exact: true })).toBeVisible();
  await expect(
    dialog.getByText("Переміщення до кошика", { exact: true }),
  ).toBeVisible();
  await dialog.locator("summary").filter({ hasText: "Зміна" }).first().click();
  await expect(
    dialog.locator("pre").filter({ visible: true }).first(),
  ).toContainText('"price"');
  await page.screenshot({ path: resolve("../.runtime/pcm-phase1-audit.png") });
  await dialog.getByRole("button", { name: "Закрити", exact: true }).click();
  await expect(page.getByLabel("Ціна PCM-TRASH", { exact: true })).toHaveValue(
    "25.50",
  );
  const card = (await (await page.request.get(base + "/products")).json())
    .items[0];
  expect(card.status).toBe("draft");
  expect(card.translations.uk.title).toBe("Українська назва");
  expect(card.attributes.nested.waterproof).toBe(true);
  expect(card.marketplaces).toEqual({ prom: true, allo: false });
  expect(card.seo_tags).toEqual(["тест"]);
});
