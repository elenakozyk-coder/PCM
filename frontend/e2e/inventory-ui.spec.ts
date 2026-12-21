import { test, expect, type Page } from "./fixtures";
import { randomUUID } from "node:crypto";
import { artifact } from "./artifacts";
import { account } from "./helpers";

async function inventorySeed(page: Page, count = 1) {
  const identity = await account(page);
  const base = `/api/v1/workspaces/${identity.workspaces[0].id}`;
  const create = async (url: string, data: object) => {
    const response = await page.request.post(url, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  const warehouse = await create(base + "/inventory/warehouses", {
    name: "Київ",
  });
  const family = await create(base + "/inventory/families", {
    base_name: "Urban Collection",
  });
  const variants = [];
  for (let index = 0; index < count; index++) {
    const card = await create(base + "/products", {
      sku: `INV-${String(index).padStart(2, "0")}`,
      title: `Urban ${index}`,
      description: "Товар для складського обліку",
      price: "120.50",
    });
    variants.push(
      await create(base + `/inventory/families/${family.id}/variants`, {
        card_id: card.id,
        color: "Бірюзовий",
        size: "M",
      }),
    );
  }
  return { identity, base, warehouse, family, variants, create };
}

test("stock-sync is explicit, zero stock needs confirmation and queued never means published", async ({
  page,
}) => {
  const { base, variants } = await inventorySeed(page);
  const cardId = variants[0].card_id;
  expect(
    (
      await page.request.post(base + "/products/review", {
        data: { card_ids: [cardId], versions: { [cardId]: 1 } },
      })
    ).ok(),
  ).toBeTruthy();
  expect(
    (
      await page.request.put(base + "/prom/connection", {
        data: {
          prom_api_token: "fictional-stock-sync-browser-token-123456789",
        },
      })
    ).ok(),
  ).toBeTruthy();
  await page.goto("/#inventory");
  await page
    .locator('[data-inventory-sku="INV-00"]')
    .getByRole("button", { name: "Prom.ua", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Prom.ua · синхронізація залишку",
  });
  await expect(
    dialog.getByLabel("Автоматично передавати залишок у Prom.ua", {
      exact: true,
    }),
  ).not.toBeChecked();
  await dialog.getByLabel("ID товару в Prom", { exact: true }).fill("12345");
  await dialog
    .getByLabel("Автоматично передавати залишок у Prom.ua", { exact: true })
    .check();
  await dialog
    .getByRole("button", { name: "Зберегти синхронізацію", exact: true })
    .click();
  await expect(dialog.locator("#inv-form-error")).toContainText(
    "Підтвердьте нульовий",
  );
  await dialog
    .getByLabel(
      "Підтверджую нульовий залишок і статус «немає в наявності» у Prom",
      { exact: true },
    )
    .check();
  await dialog
    .getByRole("button", { name: "Зберегти синхронізацію", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("tab", { name: "Prom.ua залишки", exact: true }).click();
  await expect(page.locator("#inventory-results tbody tr")).toContainText(
    "У черзі",
  );
  await expect(page.locator("#inventory-results tbody tr")).not.toContainText(
    "Підтверджено Prom",
  );
  await expect(page.getByLabel("Склад", { exact: true })).toBeHidden();
  await page.getByRole("button", { name: "Налаштувати", exact: true }).click();
  await page
    .getByLabel("Автоматично передавати залишок у Prom.ua", { exact: true })
    .uncheck();
  await page
    .getByRole("button", { name: "Зберегти синхронізацію", exact: true })
    .click();
  await expect(page.locator("#inventory-results tbody tr")).toContainText(
    "Вимкнено",
  );
  const result = await (
    await page.request.get(base + "/inventory/stock-sync")
  ).json();
  expect(result.items[0].enabled).toBe(false);
  expect(result.items[0].acknowledged_quantity).toBeNull();
  await page.screenshot({
    path: artifact("pcm-stock-sync.png"),
    fullPage: true,
    animations: "disabled",
  });
});

test("inventory UI creates a warehouse, links a catalogue SKU and completes stock lifecycle", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const identity = await account(page);
  const base = `/api/v1/workspaces/${identity.workspaces[0].id}`;
  expect(
    (
      await page.request.post(base + "/products", {
        data: {
          sku: "UI-STOCK-01",
          title: "Поло Urban",
          description: "Опис",
          price: "999",
        },
      })
    ).ok(),
  ).toBeTruthy();
  await page.goto("/#inventory");
  await expect(
    page.getByRole("heading", { name: "Склади та залишки", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Додати склад", exact: true }).click();
  await page.getByLabel("Назва складу", { exact: true }).fill("Основний склад");
  await page.getByLabel("Розташування", { exact: true }).fill("Київ");
  await page
    .getByRole("button", { name: "Створити склад", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Група товарів", exact: true })
    .click();
  await page.getByLabel("Назва групи", { exact: true }).fill("Поло");
  await page
    .getByRole("button", { name: "Створити групу", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Додати SKU до обліку", exact: true })
    .first()
    .click();
  await expect(page.getByLabel("Група товарів", { exact: true })).toBeEnabled();
  await page
    .getByLabel("Група товарів", { exact: true })
    .selectOption({ label: "Поло" });
  await expect(
    page.getByLabel("Картка каталогу", { exact: true }),
  ).toBeEnabled();
  await page
    .getByLabel("Картка каталогу", { exact: true })
    .selectOption({ label: "UI-STOCK-01 · Поло Urban" });
  await page.getByLabel("Колір", { exact: true }).fill("Смарагдовий");
  await page.getByLabel("Розмір", { exact: true }).fill("XL");
  await page
    .getByRole("button", { name: "Додати варіант", exact: true })
    .click();
  const row = page.locator('[data-inventory-sku="UI-STOCK-01"]');
  await expect(row).toContainText("Смарагдовий · XL");
  await row.getByRole("button", { name: "Коригувати", exact: true }).click();
  await page
    .getByLabel("Зміна кількості (+ надходження, − списання)", { exact: true })
    .fill("5");
  await page
    .getByLabel("Причина коригування", { exact: true })
    .fill("Початкова інвентаризація");
  await page
    .getByRole("button", { name: "Зберегти коригування", exact: true })
    .click();
  await expect(row.locator("td").nth(2)).toContainText("Для продажу: 5");
  await row.getByRole("button", { name: "Деталі", exact: true }).click();
  await page.getByRole("button", { name: "Резервувати", exact: true }).click();
  await page
    .getByLabel("Номер замовлення", { exact: true })
    .fill("UI-ORDER-42");
  await page.getByLabel("Кількість", { exact: true }).fill("99");
  await page
    .getByRole("button", { name: "Створити резерв", exact: true })
    .click();
  await expect(page.locator("#inv-form-error")).toContainText("Недостатньо");
  await page.getByLabel("Кількість", { exact: true }).fill("1");
  await page
    .getByRole("button", { name: "Створити резерв", exact: true })
    .click();
  await expect(row.locator("td").nth(3)).toHaveText("1");
  await page.getByRole("tab", { name: "Резерви", exact: true }).click();
  await page.getByRole("button", { name: "Відвантажити", exact: true }).click();
  await page
    .getByRole("button", { name: "Підтвердити відвантаження", exact: true })
    .click();
  await expect(page.locator("#inventory-results")).toContainText(
    "Відвантажено",
  );
  await page
    .getByRole("button", { name: "Повернути на склад", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Повернути на склад", exact: true })
    .click();
  await expect(page.locator("#inventory-results")).toContainText("Повернено");
  await page.getByRole("tab", { name: "Журнал рухів", exact: true }).click();
  await expect(page.locator("#inventory-results tbody tr")).toHaveCount(4);
  await page.getByRole("tab", { name: "Залишки", exact: true }).click();
  await expect(row.locator("td").nth(4)).toHaveText("5");
  await page.screenshot({
    path: artifact("pcm-inventory-desktop.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBeTruthy();
  await page
    .getByRole("button", { name: "Увімкнути світлу тему", exact: true })
    .click();
  await page.screenshot({
    path: artifact("pcm-inventory-mobile-owner.png"),
    fullPage: true,
    animations: "disabled",
  });
  expect(errors).toEqual([]);
});

test("inventory preserves an uncertain adjustment across reload and replays its exact receipt", async ({
  page,
}) => {
  const { base, variants } = await inventorySeed(page);
  await page.goto("/#inventory");
  await page
    .locator('[data-inventory-sku="INV-00"]')
    .getByRole("button", { name: "Коригувати", exact: true })
    .click();
  await page
    .getByLabel("Зміна кількості (+ надходження, − списання)", { exact: true })
    .fill("7");
  await page
    .getByLabel("Причина коригування", { exact: true })
    .fill("Операція з перерваною відповіддю");
  let requestKey = "";
  await page.route("**/inventory/adjustments", async (route) => {
    requestKey = route.request().postDataJSON().request_key;
    expect((await route.fetch()).ok()).toBeTruthy();
    await route.abort("failed");
  });
  await page
    .getByRole("button", { name: "Зберегти коригування", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Перевірка складської операції" }),
  ).toBeVisible();
  await page.unroute("**/inventory/adjustments");
  await page.reload();
  await expect(page.locator("#inventory-pending")).toContainText(
    "непідтверджена складська операція",
  );
  expect(
    (
      await (
        await page.request.get(
          base + `/inventory/variants/${variants[0].id}/stock`,
        )
      ).json()
    ).total_available,
  ).toBe(7);
  await page
    .getByRole("button", { name: "Перевірити операцію", exact: true })
    .click();
  const replay = page.waitForRequest(
    (request) =>
      request.url().endsWith("/inventory/adjustments") &&
      request.method() === "POST",
  );
  await page
    .getByRole("button", { name: "Перевірити та повторити", exact: true })
    .click();
  expect((await replay).postDataJSON().request_key).toBe(requestKey);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("#inventory-pending")).toBeEmpty();
  expect(
    (
      await (
        await page.request.get(
          base + `/inventory/variants/${variants[0].id}/stock`,
        )
      ).json()
    ).total_available,
  ).toBe(7);
  expect(
    (await (await page.request.get(base + "/inventory/ledger")).json()).total,
  ).toBe(1);
});

test("inventory pages and searches a real catalogue without rendering product markup", async ({
  page,
}) => {
  const { base, variants, warehouse, create } = await inventorySeed(page, 26);
  expect(
    (
      await page.request.put(base + `/products/${variants[0].card_id}`, {
        data: {
          sku: "INV-00",
          title: "<img src=x onerror=alert(1)>",
          description: "Текстовий товар",
          price: "120.50",
          version: 1,
        },
      })
    ).ok(),
  ).toBeTruthy();
  await create(base + "/inventory/adjustments", {
    warehouse_id: warehouse.id,
    variant_id: variants[0].id,
    quantity_delta: 3,
    request_key: randomUUID(),
    notes: "Первинний залишок",
  });
  const other = await create(base + "/inventory/warehouses", { name: "Львів" });
  await create(base + "/inventory/adjustments", {
    warehouse_id: other.id,
    variant_id: variants[0].id,
    quantity_delta: 5,
    request_key: randomUUID(),
    notes: "Другий склад",
  });
  await page.goto("/#inventory");
  await expect(page.locator("#inventory-results tbody tr")).toHaveCount(25);
  await page.getByRole("button", { name: "Далі", exact: true }).click();
  await expect(page.locator("#inventory-results tbody tr")).toHaveCount(1);
  await expect(page.locator("#inventory-page-summary")).toContainText(
    "26–26 із 26",
  );
  await page
    .getByLabel("Пошук SKU, назви або замовлення", { exact: true })
    .fill("INV-00");
  await expect(page.locator('[data-inventory-sku="INV-00"]')).toBeVisible();
  await expect(page.locator('[data-inventory-sku="INV-00"]')).toContainText(
    "<img src=x onerror=alert(1)>",
  );
  await page.getByLabel("Склад", { exact: true }).selectOption(other.id);
  await expect(
    page.locator('[data-inventory-sku="INV-00"] td').nth(2),
  ).toContainText("Для продажу: 5");
  await page
    .getByLabel("Пошук SKU, назви або замовлення", { exact: true })
    .fill("missing-product");
  await expect(page.locator("#inventory-results")).toContainText(
    "Нічого не знайдено",
  );
  await page
    .getByLabel("Пошук SKU, назви або замовлення", { exact: true })
    .fill("INV-00");
  await expect(page.locator('[data-inventory-sku="INV-00"]')).toBeVisible();
  expect(await page.locator("#inventory-results img").count()).toBe(0);
});

test("a real Worker sees inventory read-only on mobile despite the role simulator", async ({
  page,
  browser,
}) => {
  const { base, identity } = await inventorySeed(page);
  const email = `stock-worker-${randomUUID()}@example.com`;
  const invitation = await (
    await page.request.post(base + "/team/invitations", {
      data: { email, role: "worker" },
    })
  ).json();
  await page.goto("/#inventory");
  const context = await browser.newContext({
    baseURL: new URL("/", page.url()).href,
    viewport: { width: 390, height: 844 },
  });
  await context.addInitScript(() => {
    sessionStorage.setItem("pcm_beta_unlocked", "true");
  });
  try {
    const registration = await context.request.post("/api/auth/register", {
      data: {
        email,
        password: "Worker-test-42!",
        confirm_password: "Worker-test-42!",
        full_name: "Працівник складу",
        account_type: "FOP",
        workspace_name: "Private sandbox",
      },
    });
    expect(registration.status()).toBe(201);
    await context.request.post("/api/v1/auth/onboarding/complete");
    expect(
      (
        await context.request.post("/api/v1/team-invitations/accept", {
          data: { token: invitation.token },
        })
      ).ok(),
    ).toBeTruthy();
    const worker = await context.newPage();
    await worker.addInitScript(
      (id) => localStorage.setItem("active-workspace", id),
      identity.workspaces[0].id,
    );
    await worker.goto("/#inventory");
    await expect(worker.locator("#content")).toContainText("Режим перегляду");
    await expect(worker.locator('[data-inventory-sku="INV-00"]')).toBeVisible();
    await expect(
      worker.getByRole("button", { name: "Додати склад", exact: true }),
    ).toHaveCount(0);
    await expect(
      worker.getByRole("button", { name: "Коригувати", exact: true }),
    ).toHaveCount(0);
    await worker
      .getByLabel("Увійти як — симулятор ролей")
      .selectOption("owner");
    await expect(
      worker.getByRole("button", { name: "Додати SKU до обліку", exact: true }),
    ).toHaveCount(0);
    expect(
      (
        await context.request.post(base + "/inventory/warehouses", {
          data: { name: "Denied" },
        })
      ).status(),
    ).toBe(403);
    const dismiss = worker.getByRole("button", {
      name: "Закрити мобільне попередження",
      exact: true,
    });
    if (await dismiss.isVisible()) await dismiss.click();
    expect(
      await worker.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBeTruthy();
    await worker.screenshot({
      path: artifact("pcm-inventory-mobile.png"),
      fullPage: true,
      animations: "disabled",
    });
  } finally {
    await context.close();
  }
});
