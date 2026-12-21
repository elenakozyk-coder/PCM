import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

const betaCode = "PCM-BETA-2026";
const password = "PCM-audit-Long-password-760!";
const name = "Олена Перевірка";
const uid = () => randomUUID().slice(0, 8);
const edit = (page: Page) => page.getByRole("dialog", { name: /Новий товар|Редагування товару/ });

async function unlock(page: Page) {
  await page.getByLabel("Спеціальний інвайт-код").fill(betaCode);
  await page.getByRole("button", { name: "Увійти в PCM Early Access" }).click();
  await expect(page.getByLabel("Спеціальний інвайт-код")).toHaveCount(0);
}

async function register(page: Page, email = `audit-${uid()}@example.com`) {
  const response = await page.request.post("/api/auth/register", {
    data: { email, password, confirm_password: password, full_name: name, workspace_name: "Каталог перевірки", invite_code: betaCode },
  });
  expect(response.status()).toBe(201);
  return { ...(await response.json()), email };
}

async function owner(page: Page, route = "/products") {
  const session = await register(page);
  expect((await page.request.post("/api/v1/auth/onboarding/complete")).ok()).toBeTruthy();
  await page.goto(`/#${route}`);
  await unlock(page);
  const base = `/api/v1/workspaces/${session.workspaces[0].id}`;
  if (route === "/products") await expect(page.getByRole("heading", { name: /Каталог товарів/ })).toBeVisible();
  return { base, session };
}

async function seed(page: Page, base: string, input: Record<string, unknown> = {}) {
  const response = await page.request.post(base + "/products", {
    data: {
      sku: "QA-" + uid(), title: "Товар для перевірки", description: "Опис з параметрами для належної перевірки.",
      category: "Електроніка", price: 750, cost_price: 500, stock: 5,
      attributes: { Бренд: "QA" }, marketplaces: { rozetka: true, prom: true, monomarket: true },
      ...input,
    },
  });
  expect(response.status()).toBe(200);
  return response.json();
}

async function fillEditor(page: Page, sku: string, title = "Товар із браузера") {
  await page.getByRole("button", { name: "Додати товар", exact: true }).click();
  const dialog = edit(page);
  await dialog.getByLabel("Артикул", { exact: true }).fill(sku);
  await dialog.getByLabel("Назва товару").fill(title);
  await dialog.getByLabel("Ціна", { exact: true }).fill("750");
  return dialog;
}

async function saveEditor(page: Page) {
  await edit(page).getByRole("button", { name: "Зберегти товар" }).click();
  await expect(edit(page)).toHaveCount(0);
}

test("[TC-01] [TC-02] beta access rejects bad codes and survives reload", async ({ page }) => {
  await page.goto("/#/login");
  await expect(page.getByText("Закрита бета-версія PCM")).toBeVisible();
  await expect(page.getByRole("form", { name: "Вхід до акаунту" })).toHaveCount(0);
  await page.getByLabel("Спеціальний інвайт-код").fill("NOT-PCM");
  await page.getByRole("button", { name: "Увійти в PCM Early Access" }).click();
  await expect(page.getByRole("alert")).toHaveText("Невірний код доступу");
  await unlock(page);
  await expect(page.getByRole("form", { name: "Вхід до акаунту" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("form", { name: "Вхід до акаунту" })).toBeVisible();
});

test("[TC-03] [TC-04] [TC-06] onboarding, OAuth grid and strength", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/#/login");
  await unlock(page);
  const story = page.getByRole("heading", { name: /Єдиний центр керування товарами/ });
  await expect(story).toBeVisible();
  async function aligned() {
    const googleButton = page.getByRole("button", { name: "Продовжити з Google" });
    const appleButton = page.getByRole("button", { name: "Продовжити з Apple" });
    await expect(googleButton).toBeVisible();
    await expect(appleButton).toBeVisible();
    const [google, apple] = await Promise.all([googleButton.boundingBox(), appleButton.boundingBox()]);
    expect(google?.y).toBe(apple?.y);
    expect(Math.abs(google!.width - apple!.width)).toBeLessThan(1);
  }
  await aligned();
  await page.getByRole("button", { name: "Реєстрація", exact: true }).click();
  await expect(page).toHaveURL(/#\/register$/);
  await expect(page.getByRole("form", { name: "Реєстрація акаунту" })).toBeVisible();
  await expect(story).toBeVisible();
  await aligned();
  const meter = page.getByRole("progressbar", { name: "Сила пароля" });
  const input = page.getByLabel("Пароль", { exact: true });
  await input.fill("aaaa");
  await expect(meter).toHaveAttribute("aria-valuenow", "0");
  await input.fill(password);
  await expect(meter).toHaveAttribute("aria-valuenow", "4");
  await expect(page.getByText("Надійний", { exact: true })).toBeVisible();
});

test("[TC-05] both OAuth providers establish an isolated reloadable sandbox session", async ({ browser, baseURL }) => {
  for (const [provider, label] of [["google", "Google"], ["apple", "Apple"]]) {
    const context = await browser.newContext({ baseURL });
    try {
      const page = await context.newPage();
      await page.goto("/#/login");
      await unlock(page);
      await page.getByRole("button", { name: `Продовжити з ${label}` }).click();
      const dialog = page.getByRole("dialog", { name: new RegExp(label) });
      await expect(dialog).toBeVisible();
      if (provider === "google") {
        await dialog.getByRole("button", { name: /Олена Коваленко/ }).click();
      } else {
        await dialog.getByLabel("Ім’я", { exact: true }).fill("Максим Перевірка");
        await dialog.getByLabel("Електронна пошта").fill(`audit-custom-${uid()}@example.com`);
        await dialog.getByRole("button", { name: "Увійти в тестовий простір" }).click();
      }
      await expect(page).toHaveURL(/#\/dashboard$/);
      await page.reload();
      await expect(page.getByRole("heading", { name: /Дашборд/ })).toBeVisible();
      const identity = await (await page.request.get("/api/auth/me")).json();
      expect(identity.user).toMatchObject({ provider, is_guest: true });
      expect(identity.user.email).toMatch(/@sandbox\.pcm\.invalid$/);
    } finally {
      await context.close();
    }
  }
});

test("[TC-07] registration accepts an arbitrary beta email and verifies the code", async ({ page }) => {
  await page.goto("/#/register");
  await unlock(page);
  const form = page.getByRole("form", { name: "Реєстрація акаунту" });
  await form.getByLabel("Повне ім’я").fill(name);
  await form.getByLabel("Назва компанії").fill("Крамниця PCM");
  await form.getByLabel("Електронна пошта").fill(`critic-${uid()}@pcm.ua`);
  await form.getByLabel("Пароль", { exact: true }).fill(password);
  await form.getByLabel("Підтвердіть пароль", { exact: true }).fill(password);
  await form.getByRole("checkbox").check();
  const result = page.waitForResponse((response) => response.url().endsWith("/api/auth/register"));
  await form.getByRole("button", { name: "Створити акаунт" }).click();
  const response = await result;
  expect(response.status()).toBe(201);
  await expect(page).toHaveURL(/#\/verify-email\?email=/);
  await page.getByLabel("Код підтвердження").fill((await response.json()).dev_verification_code);
  await page.getByRole("button", { name: "Підтвердити пошту" }).click();
  await expect(page.getByRole("heading", { name: "Електронну пошту успішно підтверджено!" })).toBeVisible();
});

test("[TC-08] public hash verification uses one request and handles invalid links", async ({ page, browser, baseURL }) => {
  const account = await register(page);
  const context = await browser.newContext({ baseURL });
  try {
    const verify = await context.newPage();
    const failures: string[] = [];
    let calls = 0;
    verify.on("pageerror", (error) => failures.push(error.message));
    verify.on("request", (request) => { if (request.url().endsWith("/api/auth/verify-email")) calls++; });
    await verify.goto("/#/verify-email?token=test_token");
    await expect(verify.getByRole("heading", { name: /Посилання недійсне/ })).toBeVisible();
    await expect(verify.getByRole("link", { name: "Повернутися до входу" })).toHaveAttribute("href", /#\/login$/);
    await verify.getByRole("button", { name: "Надіслати лист повторно" }).click();
    await expect(verify.getByLabel("Електронна пошта")).toBeVisible();
    expect(calls).toBe(1);
    await verify.goto(`/?token=unrelated#/verify-email?token=${account.verification_token}`);
    await expect(verify.getByRole("heading", { name: "Електронну пошту успішно підтверджено!" })).toBeVisible();
    expect(calls).toBe(2);
    expect(failures).toEqual([]);
  } finally {
    await context.close();
  }
});

test("[TC-09] the fifth bad password locks login across tabs and reloads", async ({ page, context }) => {
  const address = `missing-${uid()}@example.com`;
  async function fill(target: Page) {
    await target.getByLabel("Електронна пошта").fill(address);
    await target.getByLabel("Пароль", { exact: true }).fill(password);
  }
  await page.goto("/#/login");
  await unlock(page);
  await fill(page);
  const second = await context.newPage();
  await second.goto("/#/login");
  await unlock(second);
  await fill(second);
  for (let count = 1; count <= 5; count++) {
    const response = page.waitForResponse((result) => result.url().endsWith("/api/auth/login"));
    await page.getByRole("button", { name: "Увійти", exact: true }).click();
    expect((await response).status()).toBe(count < 5 ? 401 : 429);
    if (count < 5) await expect(page.getByRole("button", { name: "Увійти", exact: true })).toBeEnabled();
  }
  await expect(page.getByRole("button", { name: "Увійти", exact: true })).toBeDisabled();
  await expect(second.getByRole("button", { name: "Увійти", exact: true })).toBeDisabled();
  await page.reload();
  await fill(page);
  await expect(page.getByText(/Повторна спроба буде доступна через 04:\d\d/)).toBeVisible();
});

test("[TC-10] beta inbox changes the password once and keeps reset links private", async ({ page, browser, baseURL }) => {
  const account = await register(page);
  await page.request.post("/api/auth/logout");
  const stranger = await browser.newContext({ baseURL });
  try {
    const reply = await stranger.request.post("/api/auth/forgot-password", { data: { email: account.email } });
    expect(await reply.json()).not.toHaveProperty("preview_token");
  } finally {
    await stranger.close();
  }
  await page.goto("/#/forgot-password");
  await page.getByLabel("Електронна пошта").fill(account.email);
  await page.getByRole("button", { name: "Надіслати інструкцію" }).click();
  await page.getByRole("button", { name: "Відкрити лист" }).click();
  await page.getByRole("link", { name: "Скинути пароль" }).click();
  const token = new URL(page.url()).hash.split("token=")[1];
  const newPassword = "New-PCM-audit-password-761!";
  await page.getByLabel("Новий пароль", { exact: true }).fill(newPassword);
  await page.getByLabel("Підтвердіть новий пароль", { exact: true }).fill(newPassword);
  await page.getByRole("button", { name: "Зберегти новий пароль" }).click();
  await expect(page).toHaveURL(/#\/login$/);
  expect((await page.request.post("/api/auth/reset-password", { data: { token, password: newPassword, confirmation: newPassword } })).status()).toBe(410);
  expect((await page.request.post("/api/auth/login", { data: { email: account.email, password: newPassword } })).ok()).toBeTruthy();
});

test("[TC-11] [TC-12] [TC-14] [TC-17] [TC-19] [TC-32] [TC-33] [TC-34] launchpad, catalog, pagination and mobile shell", async ({ page }) => {
  const { base } = await owner(page, "/dashboard");
  await expect(page.getByRole("heading", { name: /Ласкаво просимо до PCM/ })).toBeVisible();
  await page.getByRole("navigation", { name: "Основна навігація" }).getByRole("button", { name: /Каталог товарів/ }).click();
  await expect(page).toHaveURL(/#\/products$/);
  await expect(page.getByRole("heading", { name: /Ласкаво просимо до PCM/ })).toBeVisible();
  await page.getByRole("button", { name: "Завантажити 5 демо-товарів" }).click();
  await expect(page.getByText(/Показано 1–5 із 5/)).toBeVisible();
  for (let index = 0; index < 17; index++) {
    await seed(page, base, { sku: "PAGE-" + index, title: "Тестовий виріб " + index });
  }
  await page.reload();
  await expect(page.getByText(/Показано 1–20 із 22/)).toBeVisible();
  await page.getByRole("button", { name: "Остання сторінка" }).click();
  await expect(page.getByText(/Показано 21–22 із 22/)).toBeVisible();
  await page.getByLabel("Товарів на сторінці").selectOption("100");
  await expect(page.getByText(/Показано 1–22 із 22/)).toBeVisible();
  await page.getByLabel("Товарів на сторінці").selectOption("50");
  await expect(page.getByText(/Показано 1–22 із 22/)).toBeVisible();
  await page.getByLabel("Пошук товарів").fill("page-16");
  await expect(page.getByText(/Показано 1–1 із 1/)).toBeVisible();
  await page.getByRole("combobox", { name: "Фільтр за статусом" }).selectOption("archived");
  await expect(page.getByText("За цими фільтрами товарів немає")).toBeVisible();
  await page.getByRole("button", { name: "Скинути фільтри" }).click();
  await page.getByRole("button", { name: "Сітка товарів" }).click();
  const cards = page.getByRole("article");
  await expect(cards).toHaveCount(22);
  const heights = await cards.evaluateAll((items) => items.slice(0, 3).map((item) => Math.round(item.getBoundingClientRect().height)));
  expect(new Set(heights).size).toBe(1);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByRole("button", { name: "Таблиця товарів" }).click();
  await page.getByRole("checkbox", { name: /Вибрати PAGE-/ }).first().check();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.getByRole("button", { name: "Скасувати вибір" }).click();
  await page.getByRole("button", { name: "Додати товар", exact: true }).click();
  await expect(edit(page).getByRole("tab")).toHaveCount(4);
  expect((await edit(page).boundingBox())!.width).toBeLessThanOrEqual(375);
  await edit(page).getByRole("button", { name: "Закрити" }).click();
  await page.getByRole("button", { name: "Відкрити меню" }).click();
  await page.getByRole("navigation", { name: "Основна навігація" }).getByRole("button", { name: "Налаштування" }).click();
  await expect(page.getByRole("heading", { name: "Налаштування простору" })).toBeVisible();
  await expect(page.getByText("Інтеграції та API", { exact: true })).toBeVisible();
  await page.getByLabel("Ім’я у профілі", { exact: true }).fill("Катерина Перевірка");
  await page.getByRole("button", { name: "Зберегти профіль" }).click();
  await expect(page.getByText("Профіль оновлено")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Ім’я у профілі", { exact: true })).toHaveValue("Катерина Перевірка");
  await page.goto("/#/this-route-does-not-exist");
  await expect(page.getByRole("heading", { name: "Сторінку не знайдено" })).toBeVisible();
  await page.getByRole("button", { name: "Повернутися до каталогу" }).click();
  await expect(page).toHaveURL(/#\/products$/);
  await expect(page.getByLabel("Товарів на сторінці")).toHaveValue("50");
});

test("[TC-20] [TC-21] [TC-23] [TC-24] four editor tabs save a single product draft", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("openrouter_api_key", "sk-or-v1-release-test-fixture"));
  await page.route("**/api/ai/openrouter?*", async (route) => {
    if (route.request().method() === "GET") return route.continue();
    await route.fulfill({ json: {
      origin: "openrouter", model: "openai/gpt-4o-mini",
      choices: [{ message: { content: JSON.stringify({ description: "Пристрій Sony для щоденного користування.\n\nОсновні переваги\n• Бездротове підключення" }) } }],
    } });
  });
  const { base } = await owner(page);
  await page.getByRole("button", { name: "Додати товар", exact: true }).click();
  let dialog = edit(page);
  await dialog.getByRole("button", { name: "Зберегти товар" }).click();
  await expect(dialog.getByText(/Заповніть артикул/)).toBeVisible();
  await dialog.getByRole("button", { name: "Закрити" }).click();
  await expect(dialog).toHaveCount(0);
  const sku = "TC-EDITOR-" + uid();
  dialog = await fillEditor(page, sku, "Бездротовий пристрій PCM");
  await dialog.getByLabel("Категорія").fill("Електроніка");
  await dialog.getByLabel("Собівартість").fill("500");
  await expect(dialog.getByText("33,3%", { exact: true })).toBeVisible();
  await dialog.getByLabel("Ціна", { exact: true }).fill("400");
  await expect(dialog.getByText(/від’ємна маржа/)).toBeVisible();
  await dialog.getByLabel("Ціна", { exact: true }).fill("750");
  await dialog.getByRole("tab", { name: "Характеристики" }).click();
  await expect(dialog.locator("input[value='Ємність акумулятора']")).toHaveCount(1);
  await dialog.locator('[data-field="brand"]').fill("Sony");
  await dialog.getByRole("tab", { name: "Маркетплейси", exact: true }).click();
  await dialog.getByRole("checkbox", { name: "Prom.ua", exact: true }).check();
  await dialog.getByLabel("Назва для Prom.ua").fill("Опис для Prom");
  await dialog.getByRole("tab", { name: "Фото", exact: true }).click();
  await dialog.getByRole("tab", { name: "Основне", exact: true }).click();
  await expect(dialog.getByLabel("Назва товару")).toHaveValue("Бездротовий пристрій PCM");
  await dialog.getByRole("button", { name: "Згенерувати SEO-опис" }).click();
  await expect(dialog.getByRole("textbox", { name: "Опис українською" })).toContainText("Основні переваги");
  await saveEditor(page);
  const { items } = await (await page.request.get(base + "/products?q=" + sku)).json();
  expect(items[0]).toMatchObject({
    sku, category: "Електроніка", cost_price: "500.00", attributes: { Бренд: "Sony" },
    marketplace_overrides: { prom: { customTitle: "Опис для Prom" } },
  });
});

test("[TC-13] [TC-18] capture shortcut finds a new SKU and bulk operations commit together", async ({ page }) => {
  const { base } = await owner(page);
  const sku = "TEST-CTRL-K-" + uid();
  for (let index = 1; index <= 3; index++) {
    const dialog = await fillEditor(page, sku + "-" + index);
    await dialog.getByRole("textbox", { name: "Опис українською" }).fill("Повний опис для перевірки групового оновлення.");
    await saveEditor(page);
  }
  const originals = (await (await page.request.get(base + "/products")).json()).items as { id: string; version: number }[];
  const stale = Object.fromEntries(originals.map(({ id, version }, index) => [id, version + Number(index === 0)]));
  const refused = await page.request.post(base + "/products/batch/actions/duplicate", {
    data: { card_ids: originals.map(({ id }) => id), versions: stale },
  });
  expect(refused.status()).toBe(409);
  expect((await (await page.request.get(base + "/products")).json()).total).toBe(3);
  await page.getByRole("navigation").getByRole("button", { name: "Налаштування" }).click();
  await page.keyboard.press("Control+k");
  const search = page.getByRole("textbox", { name: "Швидкий пошук товарів і дій" });
  await expect(search).toBeFocused();
  await search.fill(sku + "-3");
  await expect(page.getByRole("option", { name: new RegExp(sku + "-3") })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Швидкий пошук" })).toHaveCount(0);
  await expect(edit(page).getByLabel("Артикул", { exact: true })).toHaveValue(sku + "-3");
  await edit(page).getByRole("button", { name: "Закрити" }).click();
  const all = page.getByRole("checkbox", { name: "Вибрати всі товари на сторінці" });
  await page.getByRole("checkbox", { name: `Вибрати ${sku}-1`, exact: true }).check();
  await expect(all).toHaveJSProperty("indeterminate", true);
  await all.check();
  await page.getByRole("button", { name: "Дублювати", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: /COPY-1/ })).toHaveCount(3);
  await expect(all).not.toBeChecked();
  await page.reload();
  await expect(page.getByRole("checkbox", { name: /COPY-1/ })).toHaveCount(3);
  await page.getByRole("checkbox", { name: `Вибрати ${sku}-1-COPY-1` }).check();
  await page.getByLabel("Змінити статус вибраних товарів").selectOption("archived");
  await expect(page.getByRole("row").filter({ hasText: `${sku}-1-COPY-1` })).toContainText("Архів");
  await page.getByRole("checkbox", { name: `Вибрати ${sku}-1-COPY-1` }).check();
  await page.getByRole("button", { name: "Видалити", exact: true }).click();
  await page.getByRole("dialog", { name: "Видалити вибрані товари?" }).getByRole("button", { name: "Видалити товари" }).click();
  await expect(page.getByRole("checkbox", { name: /COPY-1/ })).toHaveCount(2);
});

test("[TC-15] [TC-16] [TC-22] [TC-25] [TC-26] photos, cover cache, numeric sorting and field focus", async ({ page }) => {
  const { base } = await owner(page);
  await seed(page, base, { sku: "NUM-20", title: "Тест без фото", price: 20, cost_price: null });
  await seed(page, base, { sku: "NUM-3", price: 3 });
  await page.reload();
  const table = page.getByRole("table", { name: "Редактор каталогу товарів" });
  await table.getByRole("button", { name: "Ціна", exact: true }).click();
  await expect(table.getByRole("columnheader", { name: "Ціна" })).toHaveAttribute("aria-sort", "ascending");
  await expect(table.getByRole("row").nth(1)).toContainText("NUM-3");
  await page.getByRole("button", { name: "Сітка товарів" }).click();
  const missing = page.getByRole("article").filter({ hasText: "NUM-20" });
  await expect(missing).toContainText("Маржа");
  await expect(missing.getByText("—", { exact: true })).toHaveCount(2);
  await expect(missing.getByText("Rozetka", { exact: false }).first()).toBeVisible();
  await missing.getByText(/Перевірка маркетплейсів/).click();
  await missing.getByRole("button", { name: /Додайте мінімум 1 фото/ }).click();
  const dialog = edit(page);
  await expect(dialog.getByRole("tab", { name: "Фото", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(dialog.locator('[data-field="images-upload"]')).toBeFocused();
  await dialog.getByRole("button", { name: "Закрити" }).click();
  await missing.getByRole("button", { name: "Без фото · Додати" }).click();
  const buffers = await page.evaluate(() => ["red", "green", "blue"].map((color) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1800; canvas.height = 1500;
    const ctx = canvas.getContext("2d")!; ctx.fillStyle = color; ctx.fillRect(0, 0, 1800, 1500);
    return canvas.toDataURL("image/png").split(",")[1];
  }));
  await dialog.getByLabel("Завантажити фото товару").setInputFiles(buffers.map((buffer, index) => ({
    name: `photo-${index}.png`, mimeType: "image/png", buffer: Buffer.from(buffer, "base64"),
  })));
  const third = dialog.getByAltText("Фото товару 3");
  await expect(third).toHaveAttribute("src", /^data:image\/(webp|jpeg)/);
  const cover = await third.getAttribute("src");
  await dialog.getByRole("button", { name: "Зробити фото 3 основним" }).click();
  await expect(dialog.getByAltText("Фото товару 1")).toHaveAttribute("src", cover!);
  await saveEditor(page);
  await page.route("**/api/v1/workspaces/*/assets/*", (route) => route.fulfill({ status: 404 }));
  await page.reload();
  await page.getByRole("button", { name: "Сітка товарів" }).click();
  await expect(missing.getByAltText("Тест без фото")).toHaveAttribute("src", cover!);
  await missing.getByRole("button", { name: "Редагувати NUM-20" }).click();
  await dialog.getByRole("tab", { name: "Фото", exact: true }).click();
  await expect(dialog.getByAltText(/Фото товару \d/)).toHaveCount(3);
});

test("[TC-27] [TC-28] sandbox sync counts cards and XML download parses", async ({ page }) => {
  const { base } = await owner(page, "/marketplaces");
  const special = 'Кабель USB-C & Lightning "Pro" <2м>';
  const good = await seed(page, base, { title: special, description: "Кабель для заряджання & передавання даних ]]> у комплекті.", image_urls: ["https://example.org/picture.jpg"] });
  const bad = await seed(page, base, { title: "Тест без потрібних полів", attributes: {} });
  expect((await page.request.post(base + "/products/confirm", { data: { card_ids: [good.id, bad.id] } })).ok()).toBeTruthy();
  for (const channel of ["Rozetka", "Prom.ua", "Monomarket"]) {
    const connector = page.getByRole("region", { name: channel, exact: true });
    await connector.getByRole("button", { name: "Підключити Sandbox-кабінет" }).click();
    await connector.getByRole("button", { name: "Синхронізувати зараз" }).click();
    await expect(page.getByRole("region", { name: "Журнал синхронізацій" })).toContainText(`${channel} · Тестовий режим`);
  }
  await page.reload();
  await expect(page.getByRole("region", { name: "Журнал синхронізацій" })).toContainText("Перевірено 2 · Успішно 1 · Помилки 1");
  await page.getByRole("button", { name: "Попередній перегляд XML" }).click();
  const preview = page.getByRole("dialog", { name: "Попередній перегляд XML" });
  await expect(preview).toContainText("Вивантажено активних оферів: 2");
  await expect(preview).toContainText("SKU без публічних HTTPS-фото");
  await preview.getByRole("button", { name: "Закрити", exact: true }).click();
  const event = page.waitForEvent("download");
  await page.getByRole("button", { name: "Завантажити YML / XML прайс" }).click();
  const download = await event;
  expect(download.suggestedFilename()).toMatch(/^pcm_catalog_feed_\d{4}-\d{2}-\d{2}\.xml$/);
  const source = await readFile((await download.path())!, "utf8");
  const parsed = await page.evaluate((xml) => {
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    return { errors: doc.querySelectorAll("parsererror").length, names: [...doc.querySelectorAll("offer name")].map((node) => node.textContent) };
  }, source);
  expect(parsed.errors).toBe(0);
  expect(parsed.names).toContain(special);
});

test("[TC-29] [TC-30] [TC-31] team invitation reserves a seat and applies the exact viewer role", async ({ page, browser, baseURL }) => {
  const { base } = await owner(page, "/team");
  const team = page.getByRole("region", { name: "Команда та ролі" });
  const email = `viewer-${uid()}@example.com`;
  await team.getByLabel("Електронна пошта запрошеного").fill(email);
  await team.getByLabel("Роль запрошення").selectOption("viewer");
  await team.getByRole("button", { name: "Створити запрошення" }).click();
  await expect(team.getByText(/Очікує підтвердження/)).toBeVisible();
  await expect(team.getByText("Зарезервовано запрошеннями: 1")).toBeVisible();
  await page.reload();
  await team.getByRole("button", { name: "Відкрити тестовий лист" }).click();
  const link = await page.getByRole("link", { name: "Прийняти запрошення" }).getAttribute("href");
  expect(link).toMatch(/#\/accept-invite\?token=/);
  const context = await browser.newContext({ baseURL });
  try {
    const invitee = await context.newPage();
    await invitee.goto(link!);
    await expect(invitee.getByText("Спостерігач", { exact: true })).toBeVisible();
    await invitee.getByLabel("Ім’я та прізвище").fill("Тестовий спостерігач");
    await invitee.getByLabel("Пароль", { exact: true }).fill(password);
    await invitee.getByRole("button", { name: "Приєднатися до команди" }).click();
    await expect(invitee).toHaveURL(/#\/dashboard$/);
    await expect(invitee.getByRole("button", { name: "Додати товар", exact: true })).toBeDisabled();
    expect((await invitee.request.post(base + "/products", { data: { sku: "DENIED", title: "Не додано" } })).status()).toBe(403);
  } finally {
    await context.close();
  }
  await page.reload();
  const member = team.getByRole("row").filter({ hasText: email });
  await expect(member).toContainText("Активний");
  await expect(member).toContainText("Спостерігач");
});

test("[TC-35] queued catalog save survives F5 and replays on reconnect", async ({ page }) => {
  const { base, session } = await owner(page);
  const sku = "QUEUE-" + uid();
  await page.route("**" + base + "/products", (route) => route.request().method() === "POST"
    ? route.fulfill({ status: 503, json: { message: "Тестова перерва сервера" } }) : route.continue());
  await page.route("**" + base + "/assets", (route) =>
    route.fulfill({ status: 503, json: { message: "Тестова перерва сервера фото" } }));
  const dialog = await fillEditor(page, sku);
  await dialog.getByRole("tab", { name: "Фото", exact: true }).click();
  const photo = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 100; canvas.height = 100;
    canvas.getContext("2d")!.fillRect(0, 0, 100, 100);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await dialog.getByLabel("Завантажити фото товару").setInputFiles({
    name: "queued.png", mimeType: "image/png", buffer: Buffer.from(photo, "base64"),
  });
  await expect(dialog.getByAltText("Фото товару 1")).toHaveAttribute("src", /^data:image\//);
  await saveEditor(page);
  await expect(page.getByText(/очікує синхронізації: 1/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "Вибрати " + sku, exact: true })).toBeVisible();
  await page.unroute("**" + base + "/products");
  await page.unroute("**" + base + "/assets");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(async () => (await (await page.request.get(base + "/products?q=" + sku)).json()).total).toBe(1);
  await expect(page.getByText("Усі зміни збережено")).toBeVisible();
  const created = await page.request.post("/api/v1/workspaces", {
    data: { workspace_name: "Відновлений каталог", account_type: "FOP" },
  });
  expect(created.ok()).toBeTruthy();
  const freshWorkspace = (await created.json()).id;
  const saved = (await (await page.request.get(base + "/products?q=" + sku)).json()).items[0];
  const card = { ...saved, id: randomUUID().replaceAll("-", ""), workspace_id: freshWorkspace };
  await page.evaluate(({ card, userId }) => {
    localStorage.setItem("active-workspace", card.workspace_id);
    localStorage.setItem(`pcm_products_v1_${card.workspace_id}:${userId}:owner`, JSON.stringify({ cards: [card], pending: [] }));
  }, { card, userId: session.user.id });
  const restored = page.waitForResponse((response) => response.url().endsWith("/products/catalog/recover"));
  await page.reload();
  expect(await (await restored).json()).toMatchObject({ restored: true, items: [{ id: card.id, sku }] });
  await expect(page.getByRole("checkbox", { name: "Вибрати " + sku, exact: true })).toBeVisible();
});
