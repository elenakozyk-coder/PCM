import { test, expect, type Page } from "./fixtures";
import { randomUUID } from "node:crypto";
import { artifact } from "./artifacts";
import { pathToFileURL } from "node:url";
import path from "node:path";

import { account } from "./helpers";

test("existing app filters real products, previews mock data safely and switches table/grid", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (cause) => errors.push(cause.message));
  const identity = await account(page);
  const base = `/api/v1/workspaces/${identity.workspaces[0].id}`;
  for (const [sku, title, category] of [
    ["B-01", "Велосипед Urban", "Велосипеди"],
    ["P-01", "Смартфон Nova", "Телефони"],
  ])
    expect(
      (
        await page.request.post(base + "/products", {
          data: {
            sku,
            title,
            category,
            description: "Перевірений опис",
            price: "12500",
          },
        })
      ).ok(),
    ).toBeTruthy();
  await page.goto("/#products");
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.getByLabel("Назва B-01", { exact: true })).toBeVisible();
  await page.getByLabel("Фільтр за категорією").selectOption("Телефони");
  await expect(page.getByLabel("Назва B-01", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Назва P-01", { exact: true })).toBeVisible();
  await page.getByLabel("Фільтр за джерелом").selectOption("prom");
  await expect(page.getByText("За цими фільтрами товарів немає")).toBeVisible();
  await page.getByLabel("Фільтр за джерелом").selectOption("manual");
  await expect(page.getByLabel("Назва P-01", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "Сітка товарів", exact: true })
    .click();
  await expect(
    page.getByLabel("Картки товарів").locator("article"),
  ).toHaveCount(1);
  await page
    .getByRole("button", { name: "Переглянути приклад", exact: true })
    .click();
  await expect(
    page.getByLabel("Приклади товарів").locator("article"),
  ).toHaveCount(6);
  await page.getByLabel("Фільтр за категорією").selectOption("Одяг");
  await expect(
    page.getByLabel("Приклади товарів").locator("article"),
  ).toHaveCount(2);
  await page.getByLabel("Фільтр за джерелом").selectOption("prom");
  await expect(
    page.getByLabel("Приклади товарів").locator("article"),
  ).toHaveCount(0);
  await page.getByLabel("Фільтр за категорією").selectOption("");
  await page.getByLabel("Фільтр за джерелом").selectOption("");
  await expect(
    page
      .locator(".table-toolbar")
      .getByRole("button", { name: /Експорт/ }),
  ).toBeDisabled();
  await page.screenshot({
    path: artifact("pcm-enterprise-dashboard.png"),
    fullPage: true,
  });
  expect(
    (await (await page.request.get(base + "/products")).json()).total,
  ).toBe(2);
  await page
    .getByRole("button", { name: "Повернутися до моїх товарів", exact: true })
    .click();
  await expect(
    page.getByLabel("Картки товарів").locator("article"),
  ).toHaveCount(2);
  await page.getByLabel("Вибрати B-01", { exact: true }).check();
  await page
    .locator(".table-toolbar")
    .getByRole("button", { name: /Експорт/ })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Експорт товарів" }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("role simulator cannot grant real permissions and respects staff hierarchy", async ({
  page,
}) => {
  await account(page);
  await page.goto("/#admin");
  const role = page.getByLabel("Увійти як — симулятор ролей");
  await expect(role).toHaveValue("owner");
  await expect(
    page.getByRole("button", { name: "Видалити Анна Мельник", exact: true }),
  ).toBeEnabled();
  await role.selectOption("admin");
  await expect(
    page.getByRole("button", { name: "Забанити Артем Ткаченко", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Видалити Артем Ткаченко", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Забанити Марія Бондар", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Забанити Артем Ткаченко", exact: true })
    .click();
  await expect(
    page.getByRole("button", {
      name: "Розблокувати Артем Ткаченко",
      exact: true,
    }),
  ).toBeVisible();
  await role.selectOption("moderator");
  await expect(
    page.getByRole("button", { name: "Видалити Марія Бондар", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Забанити Анна Мельник", exact: true }),
  ).toBeDisabled();
  await role.selectOption("deputy");
  await expect(
    page.getByRole("button", { name: "Видалити Дмитро Шевченко", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", {
      name: "Видалити Олександр Коваленко",
      exact: true,
    }),
  ).toBeDisabled();
  await page.screenshot({
    path: artifact("pcm-enterprise-admin.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Команда простору", exact: true })
    .click();
  await expect(
    page.getByText("Ірина Коваленко", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText("Ваша роль: Власник", { exact: false }).first(),
  ).toBeVisible();
});

test("integration settings persist encrypted keys and never claim remote verification", async ({
  page,
}) => {
  await account(page);
  await page.goto("/#integrations");
  const card = page.getByRole("form", { name: "Інтеграція Rozetka" });
  await expect(card.getByText("Не підключено", { exact: true })).toBeVisible();
  await card
    .getByLabel("API-ключ", { exact: true })
    .fill("rozetka-local-ui-test-key");
  await card.getByRole("button", { name: "Зберегти", exact: true }).click();
  await expect(card.getByText("Ключ збережено", { exact: true })).toBeVisible();
  await expect(card.getByLabel("API-ключ", { exact: true })).toHaveValue("");
  await page.reload();
  await expect(card.getByText("Ключ збережено", { exact: true })).toBeVisible();
  await expect(card.getByLabel("API-ключ", { exact: true })).toHaveValue("");
  await page.screenshot({
    path: artifact("pcm-enterprise-integrations.png"),
    fullPage: true,
  });
});

test("mobile navigation, Sparky chat and saved themes fit the current application", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (cause) => errors.push(cause.message));
  await account(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#products");
  const dismiss = page.getByRole("button", {
    name: "Закрити мобільне попередження",
    exact: true,
  });
  if (await dismiss.isVisible()) await dismiss.click();
  await page
    .getByRole("button", { name: "Переглянути приклад", exact: true })
    .click();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBeTruthy();
  await page.screenshot({
    path: artifact("pcm-enterprise-mobile.png"),
    fullPage: false,
  });
  await page
    .getByRole("button", { name: "Відкрити меню", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Інтеграції", exact: true })
    .click();
  await expect(page).toHaveURL(/#\/integrations$/);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBeTruthy();
  await page
    .getByRole("button", { name: "Відкрити AI-помічника", exact: true })
    .click();
  const sparky = page.getByRole("dialog", { name: "Помічник каталогу" });
  await expect(sparky).toContainText("Привіт! Я Sparky");
  await sparky.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished));
  });
  const bounds = await sparky.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  await page.screenshot({
    path: artifact("pcm-enterprise-sparky.png"),
    fullPage: false,
  });
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Увімкнути світлу тему", exact: true })
    .click();
  await page.reload();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  expect(errors).toEqual([]);
});

test("single HTML keeps direct-file access behind the beta gate", async ({
  page,
}) => {
  const errors: string[] = [];
  const external: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (/^https?:/.test(request.url())) external.push(request.url());
  });
  await page.goto(pathToFileURL(path.resolve("dist", "index.html")).href);
  await expect(
    page.getByRole("heading", { level: 1 }),
  ).toBeVisible();
  await expect(page.getByLabel("Спеціальний інвайт-код")).toBeVisible();
  await expect(
    page.getByLabel("Картки товарів").locator("article"),
  ).toHaveCount(0);
  expect(external).toEqual([]);
  expect(errors).toEqual([]);
});

test("registration, product editor, cookie restoration and export use the real API", async ({
  page,
  context,
}) => {
  const email = `vanilla-${randomUUID()}@example.com`;
  const password = "Vanilla-browser-password-42!";
  const errors: string[] = [];
  const assets: string[] = [];
  page.on("pageerror", (cause) => errors.push(cause.message));
  page.on("request", (req) => {
    if (["script", "stylesheet"].includes(req.resourceType()))
      assets.push(req.url());
  });
  await page.goto("/register");
  await page.getByLabel("Повне ім’я", { exact: true }).fill("Олена Vanilla");
  await page.getByLabel("Назва компанії", { exact: true }).fill("Vanilla Store");
  await page.getByLabel("Електронна пошта", { exact: true }).fill(email);
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page
    .getByLabel("Підтвердіть пароль", { exact: true })
    .fill("Different-password!");
  await page
    .getByLabel("Назва простору", { exact: true })
    .fill("Vanilla Workspace");
  await page.getByRole("checkbox").check();
  await page
    .getByRole("button", { name: "Створити акаунт", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "Паролі не збігаються",
  );
  await page.getByLabel("Підтвердіть пароль", { exact: true }).fill(password);
  const registered = page.waitForResponse((response) => response.url().endsWith("/api/auth/register"));
  await page
    .getByRole("button", { name: "Створити акаунт", exact: true })
    .click();
  const account = await (await registered).json();
  await page.getByLabel("Код підтвердження", { exact: true }).fill(account.dev_verification_code);
  await page.getByRole("button", { name: "Підтвердити пошту", exact: true }).click();
  const loginLink = page.getByRole("link", { name: "Перейти до входу", exact: true });
  await expect(loginLink).toHaveAttribute("href", /#\/login$/);
  await loginLink.click();
  await expect(
    page.getByRole("heading", {
      name: "7 питань про ваші задачі",
      exact: true,
    }),
  ).toBeVisible();
  for (const [index, question] of [
    "Як ви зараз ведете товарний каталог?",
    "Скільки товарів у вашому асортименті?",
    "Які маркетплейси найбільше використовуєте?",
    "Найбільша рутина при підготовці карток?",
    "Як використовуватимете ШІ в PCM?",
    "Скільки працівників має доступ до каталогу?",
    "Що найважливіше для першого місяця користування?",
  ].entries()) {
    await page
      .getByLabel(`${index + 1}. ${question}`, { exact: true })
      .fill(`Відповідь ${index + 1}`);
  }
  await page
    .getByRole("button", {
      name: "Завершити та відкрити каталог",
      exact: true,
    })
    .click();
  await page.getByRole("button", { name: "Додати товар", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Новий товар", exact: true });
  await editor
    .getByLabel("Назва товару", { exact: true })
    .fill("Товар Vanilla");
  await editor.getByLabel("Артикул", { exact: true }).fill("VANILLA-001");
  await editor.getByLabel("Ціна", { exact: true }).fill("1499");
  await editor
    .getByLabel("Опис українською", { exact: true })
    .fill("Картка зі справжнього редактора.");
  await editor
    .getByRole("button", { name: "Зберегти товар", exact: true })
    .click();
  await expect(editor).toHaveCount(0);
  await expect(
    page.getByLabel("Назва VANILLA-001", { exact: true }),
  ).toHaveValue("Товар Vanilla");
  await page.reload();
  await expect(
    page.getByLabel("Назва VANILLA-001", { exact: true }),
  ).toHaveValue("Товар Vanilla");
  expect(
    (await context.cookies()).find((cookie) => cookie.name === "pim_session")
      ?.httpOnly,
  ).toBe(true);
  await page.getByLabel("Ціна VANILLA-001", { exact: true }).fill("1599");
  await page.getByLabel("Ціна VANILLA-001", { exact: true }).press("Enter");
  await expect(
    page.getByLabel("Ціна VANILLA-001", { exact: true }),
  ).not.toHaveClass(/dirty/);
  await page.getByLabel("Вибрати VANILLA-001", { exact: true }).check();
  await page
    .locator(".table-toolbar")
    .getByRole("button", { name: /Експорт/ })
    .click();
  const drawer = page.getByRole("dialog", {
    name: "Експорт товарів",
    exact: true,
  });
  const download = page.waitForEvent("download");
  await drawer
    .getByRole("button", { name: "Підтвердити й почати синхронізацію", exact: true })
    .click();
  expect((await download).suggestedFilename()).toBe("SKU-PRIM-Products.xlsx");
  await expect(drawer.getByTestId("export-result-excel")).toContainText(
    "Файл завантажено",
  );
  await drawer
    .getByRole("button", { name: "Закрити експорт", exact: true })
    .click();
  await page.getByRole("button", { name: "Вийти", exact: true }).click();
  await page.getByLabel("Електронна пошта", { exact: true }).fill(email);
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Увійти", exact: true }).click();
  await expect(
    page.getByLabel("Назва VANILLA-001", { exact: true }),
  ).toHaveValue("Товар Vanilla");
  expect(assets).toEqual([]);
  expect(errors).toEqual([]);
});

test("editor restores an IndexedDB draft without changing the server product", async ({
  page,
}) => {
  const identity = await account(page);
  const base = `/api/v1/workspaces/${identity.workspaces[0].id}`;
  const response = await page.request.post(base + "/products", {
    data: {
      sku: "DRAFT-LOCAL",
      title: "Збережений товар",
      description: "Оригінал",
      price: "99",
    },
  });
  expect(response.ok()).toBeTruthy();
  await page.goto("/#products");
  await page
    .getByRole("button", { name: "Редагувати DRAFT-LOCAL", exact: true })
    .click();
  await page
    .getByLabel("Назва товару", { exact: true })
    .fill("Локальна чернетка");
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          new Promise<number>((resolve) => {
            const opening = indexedDB.open("sku-prim-drafts", 1);
            opening.onsuccess = () => {
              const db = opening.result;
              const req = db
                .transaction("drafts")
                .objectStore("drafts")
                .count();
              req.onsuccess = () => {
                resolve(req.result);
                db.close();
              };
            };
          }),
      ),
    )
    .toBe(1);
  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toContain("незбережені зміни");
    await dialog.accept();
  });
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Редагувати DRAFT-LOCAL", exact: true })
    .click();
  await expect(page.getByLabel("Назва товару", { exact: true })).toHaveValue(
    "Локальна чернетка",
  );
  expect(
    (await (await page.request.get(base + "/products")).json()).items[0].title,
  ).toBe("Збережений товар");
});

test("workspace lockdown hides private tools and requires the Boss proof before reopening", async ({
  page,
}) => {
  const identity = await account(page);
  const ws = identity.workspaces[0];
  let locked = true;
  let productRequests = 0;
  await page.route("**/api/v1/auth/me", (route) =>
    route.fulfill({
      json: {
        ...identity,
        user: { ...identity.user, onboarded: true },
        workspaces: [
          {
            ...ws,
            security_locked_at: locked ? "2026-10-31T10:00:00Z" : null,
            security_incident_id: locked ? "a".repeat(32) : null,
          },
        ],
      },
    }),
  );
  await page.route(`**/api/v1/workspaces/${ws.id}/security/status`, (route) =>
    route.fulfill({
      json: {
        locked,
        can_unlock: true,
        incident_id: "a".repeat(32),
        totp_enabled: false,
        password_confirmation_available: true,
        recovery_codes_remaining: 0,
        telegram_chat_id: "",
        email_configured: false,
        telegram_configured: false,
        notifications: [],
        recent_login_available: false,
      },
    }),
  );
  await page.route(`**/api/v1/workspaces/${ws.id}/security/unlock`, (route) => {
    const proof = route.request().postDataJSON();
    expect(proof.password).toBe("confirmed-boss-password");
    expect(proof.code || "").toBe("");
    expect(proof.incident_id).toBe("a".repeat(32));
    locked = false;
    return route.fulfill({
      json: {
        locked: false,
        can_unlock: true,
        incident_id: null,
        locked_at: null,
        message: "",
        totp_enabled: false,
        password_confirmation_available: true,
        recovery_codes_remaining: 0,
        telegram_chat_id: "",
        email_configured: false,
        telegram_configured: false,
        notifications: [],
        recent_login_available: false,
      },
    });
  });
  page.on("request", (request) => {
    if (request.url().includes(`/workspaces/${ws.id}/products?`))
      productRequests++;
  });
  await page.goto("/#products");
  await expect(
    page.getByText(
      "Suspicious activity detected. Awaiting Boss's confirmation.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Відкрити AI-помічника", exact: true }),
  ).toHaveCount(0);
  expect(productRequests).toBe(0);
  const lockScreen = page.getByRole("alert", {
    name: "Блокування робочого простору",
    exact: true,
  });
  await lockScreen
    .getByLabel("Пароль Boss", { exact: true })
    .fill("confirmed-boss-password");
  await lockScreen
    .getByRole("button", { name: "Підтвердити та розблокувати", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: /Каталог товарів/ }),
  ).toBeVisible();
  await expect.poll(() => productRequests).toBeGreaterThan(0);
});

test("preflight reports the SKU error and prevents a marketplace write or premature confirmation", async ({
  page,
}) => {
  const identity = await account(page);
  const base = `/api/v1/workspaces/${identity.workspaces[0].id}`;
  const card = await (
    await page.request.post(base + "/products", {
      data: {
        sku: "ZERO-PRICE",
        title: "Товар без ціни",
        description: "Опис готовий",
        price: "0",
      },
    })
  ).json();
  expect(
    (
      await page.request.put(base + "/prom/connection", {
        data: {
          prom_api_token: "local-preflight-test-no-real-api",
        },
      })
    ).ok(),
  ).toBeTruthy();
  let writes = 0;
  page.on("request", (req) => {
    if (
      req.url().endsWith("/prom/sync") ||
      req.url().endsWith("/products/confirm") ||
      req.url().endsWith("/products/review")
    )
      writes++;
  });
  await page.goto("/#products");
  await page.getByLabel("Вибрати ZERO-PRICE", { exact: true }).check();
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
  await expect(drawer.getByRole("alert")).toContainText("ZERO-PRICE");
  await expect(drawer.getByRole("alert")).toContainText("додатну ціну");
  expect(writes).toBe(0);
  expect(
    (await (await page.request.get(base + "/products")).json()).items.find(
      (p: { id: string }) => p.id === card.id,
    ).status,
  ).toBe("draft");
});

test("a concurrently edited selection is not silently reviewed or exported", async ({
  page,
}) => {
  const identity = await account(page);
  const base = `/api/v1/workspaces/${identity.workspaces[0].id}`;
  const card = await (
    await page.request.post(base + "/products", {
      data: {
        sku: "REVIEW-CONFLICT",
        title: "Початкова назва",
        description: "Перевірений опис",
        price: "100",
      },
    })
  ).json();
  await page.goto("/#products");
  await page.getByLabel("Вибрати REVIEW-CONFLICT", { exact: true }).check();
  expect(
    (
      await page.request.put(base + "/products/" + card.id, {
        data: {
          sku: card.sku,
          title: "Оновлення іншого менеджера",
          description: card.description,
          price: card.price,
          version: card.version,
        },
      })
    ).ok(),
  ).toBeTruthy();
  let exports = 0;
  page.on("request", (req) => {
    if (req.url().includes("/export/xlsx")) exports++;
  });
  await page
    .locator(".table-toolbar")
    .getByRole("button", { name: /Експорт/ })
    .click();
  const drawer = page.getByRole("dialog", {
    name: "Експорт товарів",
    exact: true,
  });
  await drawer
    .getByRole("button", {
      name: "Підтвердити й почати синхронізацію",
      exact: true,
    })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "Вибрану картку вже змінено",
  );
  expect(exports).toBe(0);
  const current = (await (await page.request.get(base + "/products")).json())
    .items[0];
  expect(current.status).toBe("draft");
  expect(current.title).toBe("Оновлення іншого менеджера");
});
