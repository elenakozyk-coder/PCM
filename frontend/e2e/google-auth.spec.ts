import { expect, test } from "@playwright/test";

test("a returning user can reach login without a new beta invitation", async ({ page }) => {
  await page.goto("/#/login");
  await expect(page.getByText("Закрита бета-версія PCM")).toBeVisible();
  await page.getByRole("button", { name: "У мене вже є акаунт — Увійти" }).click();
  await expect(page.getByRole("form", { name: "Вхід до акаунту" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Продовжити з Google" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Пробний вхід/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Реєстрація", exact: true }).click();
  await expect(page.getByText("Закрита бета-версія PCM")).toBeVisible();
});

test("Google registration sends the chosen workspace and handles cancelled consent", async ({ page }) => {
  const capabilities = await (await page.request.get("/api/v1/auth/capabilities")).json();
  test.skip(!capabilities.google, "Requires a configured test OAuth client on the backend.");

  await page.route("https://accounts.google.com/**", async (route) => {
    const authorization = new URL(route.request().url());
    expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
    const callback = new URL(authorization.searchParams.get("redirect_uri")!);
    callback.searchParams.set("state", authorization.searchParams.get("state")!);
    callback.searchParams.set("error", "access_denied");
    await route.fulfill({ status: 302, headers: { location: callback.href } });
  });

  await page.goto("/#/register");
  await page.getByLabel("Спеціальний інвайт-код").fill("PCM-BETA-2026");
  await page.getByRole("button", { name: "Увійти в PCM Early Access" }).click();
  await page.getByRole("button", { name: "Продовжити з Google" }).click();
  const dialog = page.getByRole("dialog", { name: "Реєстрація через Google" });
  await dialog.getByLabel("Тип акаунту").selectOption("Company");
  await dialog.getByLabel("Назва простору").fill("Google test workspace");
  await dialog.getByRole("checkbox").check();
  const started = page.waitForRequest((request) => request.url().endsWith("/api/v1/auth/google/start"));
  await dialog.getByRole("button", { name: "Продовжити з Google" }).click();
  expect((await started).postDataJSON()).toMatchObject({
    mode: "register", account_type: "Company", workspace_name: "Google test workspace",
    accepted_terms: true, invite_code: "PCM-BETA-2026",
  });
  await expect(page).toHaveURL(/#\/register\?google_error=cancelled$/);
  await expect(page.getByRole("alert")).toContainText("Вхід через Google скасовано");
  expect((await page.request.get("/api/v1/auth/me")).status()).toBe(401);
});
