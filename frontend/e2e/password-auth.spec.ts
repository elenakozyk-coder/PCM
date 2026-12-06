import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { artifact } from "./artifacts";

test("real password registration, cookie restoration, Bearer requests and persistent account data", async ({
  page,
  context,
}) => {
  const email = `auth-e2e-${randomUUID()}@example.com`;
  const password = ` Test-${randomUUID()}! `;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let registrations = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/auth/register")) registrations += 1;
  });
  await page.goto("/register");
  await expect(
    page.getByRole("heading", { name: "Створіть свій акаунт" }),
  ).toBeVisible();
  await page.getByLabel("Повне ім’я", { exact: true }).fill("Ірина Тестова");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page
    .getByLabel("Підтвердіть пароль", { exact: true })
    .fill("Mismatch-password!");
  await page.getByLabel("Тип акаунту").selectOption("Company");
  await page.getByLabel("Назва простору").fill("Auth Test Studio");
  await page
    .getByRole("button", { name: "Створити акаунт", exact: true })
    .click();
  await expect(page.getByRole("alert")).toHaveText("Паролі не збігаються");
  expect(registrations).toBe(0);
  await page.getByLabel("Підтвердіть пароль", { exact: true }).fill(password);
  await page.screenshot({
    path: artifact("auth-register-desktop.png"),
    fullPage: true,
  });
  const registered = page.waitForResponse((response) =>
    response.url().endsWith("/api/auth/register"),
  );
  await page
    .getByRole("button", { name: "Створити акаунт", exact: true })
    .click();
  const response = await registered;
  expect(response.status()).toBe(201);
  const session = await response.json();
  expect(session.user.is_active).toBe(true);
  expect(session.user.is_guest).toBe(false);
  expect(session.user.workspace_id).toBe(session.workspaces[0].id);
  await expect(
    page.getByRole("heading", { name: "Ваш каталог. Ваші правила." }),
  ).toBeVisible();
  expect(registrations).toBe(1);
  await page
    .getByRole("button", { name: "Ознайомився, перейти до каталогу" })
    .click();
  await expect(page).toHaveURL(/\/#products$/);
  const base = `/api/v1/workspaces/${session.user.workspace_id}`;
  const created = await page.request.post(base + "/products", {
    data: {
      sku: "PERSIST-001",
      title: "Тест постійного акаунту",
      description: "Зберігається після повторного входу.",
      price: "99",
      currency: "UAH",
    },
  });
  expect(created.status()).toBe(200);
  const productsRequest = page.waitForRequest((request) =>
    request.url().includes(base + "/products?"),
  );
  await page.reload();
  expect((await productsRequest).headers().authorization).toBe(
    "Bearer " + session.access_token,
  );
  await expect(
    page.getByLabel("Назва PERSIST-001", { exact: true }),
  ).toBeVisible();
  const cookie = (await context.cookies()).find(
    (item) => item.name === "pim_session",
  );
  expect(cookie?.httpOnly).toBe(true);
  expect(cookie?.sameSite).toBe("Lax");
  expect(await page.evaluate(() => Object.values(localStorage))).not.toContain(
    session.access_token,
  );
  expect(
    await page.evaluate(() => Object.values(sessionStorage)),
  ).not.toContain(session.access_token);
  const connection = await page.request.get(base + "/prom/connection");
  expect(connection.status()).toBe(200);
  expect((await connection.json()).can_manage).toBe(true);
  await page.getByRole("button", { name: "Вийти", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect((await page.request.get(base + "/products")).status()).toBe(401);
  expect(
    (
      await page.request.get(base + "/products", {
        headers: { Authorization: "Bearer " + session.access_token },
      })
    ).status(),
  ).toBe(401);
  await page.getByLabel("Email", { exact: true }).fill(email.toUpperCase());
  await page.getByLabel("Пароль", { exact: true }).fill("Incorrect-password!");
  await page.getByRole("button", { name: "Увійти", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "Неправильний email або пароль",
  );
  await expect(
    page.getByText("Сесія завершена. Увійдіть знову", { exact: true }),
  ).not.toBeVisible();
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Увійти", exact: true }).click();
  await expect(
    page.getByLabel("Назва PERSIST-001", { exact: true }),
  ).toBeVisible();
  const me = await (await page.request.get("/api/auth/me")).json();
  expect(me.user.id).toBe(session.user.id);
  expect(me.workspaces).toHaveLength(1);
  expect(me.user.onboarded).toBe(true);
  expect(errors).toEqual([]);
});

test("private URLs redirect to login and registration fits mobile in both themes", async ({
  page,
}) => {
  for (const path of ["/dashboard", "/products", "/#products"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login$/);
    await expect(
      page.getByRole("form", { name: "Вхід до акаунту" }),
    ).toBeVisible();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Реєстрація", exact: true }).click();
  await expect(page).toHaveURL(/\/register$/);
  await page.getByLabel("Пароль", { exact: true }).fill("Safe-password!");
  await expect(page.getByLabel("Пароль", { exact: true })).toHaveAttribute(
    "type",
    "password",
  );
  await page
    .getByRole("button", { name: "Показати: Пароль", exact: true })
    .click();
  await expect(page.getByLabel("Пароль", { exact: true })).toHaveAttribute(
    "type",
    "text",
  );
  await page
    .getByRole("button", { name: "Приховати: Пароль", exact: true })
    .click();
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => localStorage.setItem("theme", value), theme);
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Створіть свій акаунт" }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: artifact(`auth-register-mobile-${theme}.png`),
      fullPage: true,
    });
  }
});

test("pending login blocks duplicate submissions; a malformed success remains a form error", async ({
  page,
}) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let attempts = 0;
  await page.route("**/api/auth/login", async (route) => {
    attempts += 1;
    await gate;
    await route.fulfill({ json: { invalid: "missing user and JWT" } });
  });
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill("owner@example.com");
  await page.getByLabel("Пароль", { exact: true }).fill("Safe-password!");
  await page.getByRole("button", { name: "Увійти", exact: true }).click();
  await expect(page.getByLabel("Email", { exact: true })).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Реєстрація", exact: true }),
  ).toBeDisabled();
  await expect(page.getByRole("button", { name: /Увійти/ })).toBeDisabled();
  expect(attempts).toBe(1);
  release();
  await expect(page.getByRole("alert")).toContainText(
    "некоректні дані авторизації",
  );
  await expect(page.getByLabel("Email", { exact: true })).toBeEnabled();
  await expect(page).toHaveURL(/\/login$/);
});
