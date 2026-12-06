import { test, expect } from "@playwright/test";
import { artifact } from "./artifacts";

test("guest onboarding, draft persistence, inline review, hover, drawer, billing and logs", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Пробний вхід" }),
  ).toBeVisible();
  await page.screenshot({ path: artifact("ui-auth.png"), fullPage: true });
  await page.getByRole("button", { name: "Пробний вхід" }).click();
  await expect(
    page.getByRole("heading", { name: "Ваш каталог. Ваші правила." }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Ознайомився, перейти до каталогу" })
    .click();
  await expect(
    page.getByRole("heading", { name: /Каталог товарів/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Додати товар", exact: true }).click();
  await page.getByLabel("Артикул", { exact: true }).fill("E2E-001");
  await page
    .getByLabel("Назва товару", { exact: true })
    .pressSequentially("Біла футболка");
  await expect(page.getByLabel("Назва товару", { exact: true })).toHaveValue(
    "Біла футболка",
  );
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Додати товар", exact: true }).click();
  await expect(page.getByLabel("Назва товару", { exact: true })).toHaveValue(
    "Біла футболка",
  );
  await page.getByRole("tab", { name: "Опис UA/RU" }).click();
  await page
    .getByRole("textbox", { name: "Опис (UA)", exact: true })
    .fill(
      "Біла футболка для повсякденного образу.\n\nПеревірений опис для каталогу.",
    );
  await page.getByRole("tab", { name: "Ціни та канали" }).click();
  await page.getByLabel("Ціна", { exact: true }).fill("499");
  await page.getByRole("tab", { name: "Характеристики" }).click();
  await page.getByLabel("Висота, см").fill("20");
  await page.getByLabel("Вага, кг").fill("0.25");
  await page.getByRole("button", { name: "Зберегти товар" }).click();
  await expect(page.getByLabel("Назва E2E-001")).toBeVisible();
  await page.getByLabel("Назва E2E-001").fill("Біла футболка кежуал");
  const save = page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().includes("/products/"),
  );
  await page.getByLabel("Назва E2E-001").press("Tab");
  expect((await save).status()).toBe(200);
  await page.getByRole("heading", { name: /Каталог товарів/ }).hover();
  await page.getByLabel("Назва E2E-001").hover();
  await page.waitForTimeout(1400);
  await expect(page.getByRole("tooltip")).not.toBeVisible();
  await expect(page.getByRole("tooltip")).toBeVisible({ timeout: 1500 });
  await page.screenshot({
    path: artifact("ui-catalog-light.png"),
    fullPage: true,
  });
  await page.getByRole("heading", { name: /Каталог товарів/ }).hover();
  await page.getByLabel("Вибрати E2E-001", { exact: true }).check();
  await page.keyboard.press("Control+Enter");
  await expect(
    page.getByRole("dialog", { name: "Експорт товарів" }),
  ).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: /Google Sheets/ }),
  ).toBeDisabled();
  const file = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Підтвердити й почати синхронізацію" })
    .click();
  expect((await file).suggestedFilename()).toBe("SKU-PRIM-Products.xlsx");
  await expect(
    page.getByText("Файл завантажено", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Увімкнути темну тему" }).click();
  await page.screenshot({
    path: artifact("ui-catalog-dark.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Тариф і підписка", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "План для вашого масштабу" }),
  ).toBeVisible();
  await expect(page.getByText("ПОПУЛЯРНИЙ", { exact: true })).toBeVisible();
  await page.screenshot({ path: artifact("ui-billing.png"), fullPage: true });
  await page
    .getByRole("button", { name: "Журнал операцій", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Журнал операцій" }),
  ).toBeVisible();
  await expect(page.getByText(/Файл експорту сформовано/)).toBeVisible();
  const logFile = page.waitForEvent("download");
  await page.getByRole("button", { name: "Експорт Excel" }).click();
  expect((await logFile).suggestedFilename()).toMatch(
    /^SKU-PRIM-Log-.*\.xlsx$/,
  );
  await page.getByRole("button", { name: "Налаштування", exact: true }).click();
  await page.getByLabel("Ім’я у профілі").fill("Гість beta");
  await page.getByRole("button", { name: "Зберегти профіль" }).click();
  await expect(page.getByText("Гість beta", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "Каталог товарів", exact: false })
    .click();
  await page.route("**/api/v1/workspaces/*/generation/capabilities", (route) =>
    route.fulfill({
      json: {
        provider: "Anthropic",
        model: "claude-sonnet-5-5",
        configured: true,
        ready: true,
        reason: null,
        message: "Налаштування Claude задано",
        max_images: 5,
        price_currency: "UAH",
      },
    }),
  );
  await page.route("**/api/v1/workspaces/*/batches", (route) =>
    route.fulfill({
      status: 503,
      json: { status: "error", code: 503, message: "AI ще не підключено" },
    }),
  );
  await page.getByRole("button", { name: "Згенерувати з AI" }).click();
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 20;
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await page.getByLabel("Вибрати фото товарів").setInputFiles({
    name: "product.png",
    mimeType: "image/png",
    buffer: Buffer.from(png, "base64"),
  });
  await page.getByRole("button", { name: "Згенерувати", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("AI ще не підключено");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("button", { name: "Закрити мобільне попередження", exact: true })
    .click();
  await page.getByRole("button", { name: "Відкрити меню" }).click();
  await page
    .getByRole("button", { name: "Каталог товарів", exact: false })
    .click();
  await expect
    .poll(async () => (await page.locator(".sidebar").boundingBox())?.x)
    .toBeLessThan(-240);
  await page.screenshot({ path: artifact("ui-mobile.png"), fullPage: true });
  expect(errors).toEqual([]);
});
