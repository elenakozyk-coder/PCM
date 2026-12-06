import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { artifact } from "./artifacts";

const password = "Phase-two-browser-test!";
async function register(
  page: Page,
  email = `phase2-${randomUUID()}@example.com`,
) {
  const response = await page.request.post("/api/auth/register", {
    data: {
      email,
      password,
      confirm_password: password,
      full_name: "PCM Exporter",
      account_type: "Company",
      workspace_name: "PCM Phase Two",
    },
  });
  expect(response.status()).toBe(201);
  await page.request.post("/api/v1/auth/onboarding/complete");
  return response.json();
}

test("real achievements, private leaderboard, persisted preferences and default light theme", async ({
  page,
}) => {
  const identity = await register(page);
  const base = `/api/v1/workspaces/${identity.workspaces[0].id}`;
  const response = await page.request.post(base + "/products", {
    data: {
      sku: "PCM-PHASE2",
      title: "Товар для команди",
      description: "Опис перевірено",
      price: "99",
    },
  });
  expect(response.ok()).toBeTruthy();
  const card = await response.json();
  await page.request.post(base + "/products/confirm", {
    data: { card_ids: [card.id] },
  });
  for (let i = 0; i < 2; i++)
    expect(
      (
        await page.request.post(base + "/export/csv", {
          data: { card_ids: [card.id] },
        })
      ).ok(),
    ).toBeTruthy();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/#achievements");
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await expect(page.locator("article[data-earned]")).toHaveCount(50);
  await expect(page.locator('article[data-earned="true"]')).toHaveCount(6);
  await expect(page.getByLabel("Підказка PCM")).toBeVisible();
  await page
    .getByRole("button", { name: "Рейтинг експортерів", exact: true })
    .click();
  await expect(
    page.getByText("PCM Exporter · Ви", { exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Долучитися до рейтингу", exact: true })
    .click();
  await expect(
    page.getByText("PCM Exporter · Ви", { exact: true }),
  ).toBeVisible();
  const leaders = await (await page.request.get(base + "/leaderboard")).json();
  expect(leaders.items[0].exported_versions).toBe(1);
  expect(leaders.items[0].email).toBeUndefined();
  await page.screenshot({
    path: artifact("pcm-phase2-leaderboard.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Приховати мене з рейтингу", exact: true })
    .click();
  await expect(
    page.getByText("PCM Exporter · Ви", { exact: true }),
  ).toHaveCount(0);
  await page.goto("/#settings");
  await page.getByLabel("Темна тема", { exact: true }).check();
  await page.getByLabel("Підказки зірки PCM", { exact: true }).uncheck();
  await expect(page.getByLabel("Підказка PCM")).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByLabel("Підказки зірки PCM", { exact: true }),
  ).not.toBeChecked();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.getByLabel("Темна тема", { exact: true }).uncheck();
  await page.setViewportSize({ width: 390, height: 844 });
  const warning = page.getByLabel("Мобільні обмеження");
  await expect(warning).toContainText(
    "Some heavy features are unavailable. Please use a Desktop for full experience.",
  );
  await expect.poll(async () => (await page.locator(".sidebar").boundingBox())?.x).toBeLessThan(-240);
  await page.evaluate(() => scrollTo(0, 0));
  await page.screenshot({
    path: artifact("pcm-phase2-mobile.png"),
    fullPage: false,
  });
  await page
    .getByRole("button", { name: "Закрити мобільне попередження", exact: true })
    .click();
  await page.reload();
  await expect(warning).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBeTruthy();
});

test("authenticated permission abuse locks Boss and Worker, then Boss confirms recovery", async ({
  page,
  browser,
}) => {
  const suffix = randomUUID();
  const owner = await register(page, `phase2-boss-${suffix}@example.com`);
  const wid = owner.workspaces[0].id,
    base = `/api/v1/workspaces/${wid}`;
  const workerEmail = `phase2-worker-${suffix}@example.com`;
  const invitation = await page.request.post(base + "/team/invitations", {
    data: { email: workerEmail, role: "worker" },
  });
  expect(invitation.ok()).toBeTruthy();
  const invitationData = await invitation.json();
  const workerContext = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
  });
  try {
    const worker = await workerContext.newPage();
    await register(worker, workerEmail);
    const joined = await worker.request.post(
      "/api/v1/team-invitations/accept",
      { data: { token: invitationData.token } },
    );
    expect(joined.ok()).toBeTruthy();
    await worker.goto("/#products");
    await worker
      .getByLabel("Робочий простір", { exact: true })
      .selectOption(wid);
    await page.goto("/#products");
    await expect(
      page.getByRole("heading", { name: /^Каталог товарів/ }),
    ).toBeVisible();
    for (let count = 0; count < 20; count++) {
      const rejected = await worker.request.post(base + "/products/confirm", {
        data: { card_ids: ["unknown"] },
      });
      expect(rejected.status()).toBe(count === 19 ? 423 : 403);
    }
    await expect(page.getByLabel("Блокування робочого простору")).toBeVisible({
      timeout: 10000,
    });
    await expect(
      worker.getByLabel("Блокування робочого простору"),
    ).toContainText("Підтвердження доступне лише Boss");
    await expect(
      page.getByText(
        "Suspicious activity detected. Awaiting Boss's confirmation.",
        { exact: true },
      ),
    ).toBeVisible();
    expect((await worker.request.get(base + "/products")).status()).toBe(423);
    await page.screenshot({
      path: artifact("pcm-phase2-lockdown.png"),
      fullPage: true,
    });
    await page.getByLabel("Пароль Boss", { exact: true }).fill(password);
    await page
      .getByRole("button", { name: "Підтвердити та розблокувати", exact: true })
      .click();
    await expect(page.getByLabel("Блокування робочого простору")).toHaveCount(
      0,
    );
    await expect(worker.getByLabel("Блокування робочого простору")).toHaveCount(
      0,
      { timeout: 10000 },
    );
    expect((await worker.request.get(base + "/products")).status()).toBe(200);
  } finally {
    await workerContext.close();
  }
});
