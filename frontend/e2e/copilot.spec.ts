import { expect, test, type Page } from "@playwright/test";
import { artifact } from "./artifacts";

const local = {
  mode: "local",
  reason: "missing_key",
  message:
    "Швидкі команди працюють без AI. Для довільних запитів Claude ще не підключено.",
  can_create_workspace: true,
  routes: ["products", "billing", "library", "settings", "logs"],
};
const ai = {
  ...local,
  mode: "claude",
  reason: null,
  message:
    "Швидкі команди виконуються одразу. Інші запити про товари та PIM обробляє Claude.",
};
const base = "**/api/v1/workspaces/copilot-*";

async function setup(page: Page, aiMode = false) {
  const workspaces = [
    {
      id: "copilot-ui",
      name: "Everyday Studio",
      account_type: "Company",
      plan: "STANDARD",
      mcp_enabled: aiMode,
      product_count: 0,
    },
    {
      id: "copilot-second",
      name: "Second Studio",
      account_type: "FOP",
      plan: "LITE",
      mcp_enabled: false,
      product_count: 0,
    },
  ];
  await page.route("**/api/v1/auth/me", (route) =>
    route.fulfill({
      json: {
        user: {
          id: "copilot-owner",
          name: "Ірина",
          email: "owner@example.com",
          is_guest: false,
          onboarded: true,
          expires_at: null,
        },
        workspaces,
      },
    }),
  );
  await page.route(base + "/products?*", (route) =>
    route.fulfill({ json: { items: [], total: 0 } }),
  );
  await page.route(base + "/copilot/capabilities", (route) =>
    route.fulfill({ json: aiMode ? ai : local }),
  );
  await page.goto("/#products");
  await expect(
    page.getByRole("heading", { name: /Каталог товарів/ }),
  ).toBeVisible();
  return { workspaces };
}

async function open(page: Page) {
  await page.getByRole("button", { name: "Відкрити AI-помічника" }).click();
  const assistant = page.getByRole("dialog", { name: "Помічник каталогу" });
  await expect(assistant).toBeVisible();
  await expect(
    assistant.getByRole("button", { name: "Каталог", exact: true }),
  ).toBeEnabled();
  return assistant;
}

test("real guest commands navigate all five sections without an AI key and preserve guest restrictions", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let creates = 0;
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/v1/workspaces"
    )
      creates++;
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Пробний вхід" }).click();
  await page
    .getByRole("button", { name: "Ознайомився, перейти до каталогу" })
    .click();
  const assistant = await open(page);
  const input = assistant.getByLabel("Повідомлення помічнику");
  await input.fill("Перекинь мене в налаштування профілю");
  await input.press("Enter");
  await expect(page).toHaveURL(/#settings$/);
  await expect(assistant.getByRole("log")).toContainText(
    "Відкрито розділ «Налаштування»",
  );
  for (const [button, hash] of [
    ["Тарифи", "billing"],
    ["Журнал", "logs"],
    ["Бібліотека знань", "library"],
    ["Каталог", "products"],
  ]) {
    await assistant.getByRole("button", { name: button, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`#${hash}$`));
  }
  await assistant
    .getByRole("button", { name: "Новий простір", exact: true })
    .click();
  await expect(assistant.getByRole("log")).toContainText(
    "У пробному режимі створення додаткових просторів недоступне",
  );
  await expect(
    page.getByRole("dialog", { name: "Новий робочий простір" }),
  ).toHaveCount(0);
  expect(creates).toBe(0);
  expect(errors).toEqual([]);
});

test("workspace command opens a form; the user explicitly confirms creation", async ({
  page,
}) => {
  const data = await setup(page);
  let creates = 0;
  await page.route(base + "/copilot", (route) =>
    route.fulfill({ json: { action: "open_workspace", source: "local" } }),
  );
  await page.route("**/api/v1/workspaces", (route) => {
    creates++;
    const body = route.request().postDataJSON();
    data.workspaces.push({
      id: "copilot-new",
      name: body.workspace_name,
      account_type: body.account_type,
      plan: "LITE",
      mcp_enabled: false,
      product_count: 0,
    });
    return route.fulfill({ json: { id: "copilot-new" } });
  });
  const assistant = await open(page);
  await expect(
    assistant.getByText("Швидкі команди · без AI", { exact: true }),
  ).toBeVisible();
  await assistant
    .getByRole("button", { name: "Новий простір", exact: true })
    .click();
  const form = page.getByRole("dialog", { name: "Новий робочий простір" });
  await expect(form).toBeVisible();
  await expect(assistant).not.toBeVisible();
  expect(creates).toBe(0);
  await page.keyboard.press("Escape");
  await expect(form).not.toBeVisible();
  await expect(
    page.getByRole("button", { name: "Відкрити AI-помічника" }),
  ).toBeFocused();
  await open(page);
  await assistant
    .getByRole("button", { name: "Новий простір", exact: true })
    .click();
  await form.getByLabel("Назва", { exact: true }).fill("New Product Studio");
  await form.getByLabel("Тип акаунту").selectOption("Company");
  await form
    .getByRole("button", { name: "Створити простір", exact: true })
    .click();
  await expect(form).not.toBeVisible();
  await expect(page.getByLabel("Робочий простір", { exact: true })).toHaveValue(
    "copilot-new",
  );
  expect(creates).toBe(1);
});

test("retry after a failed session refresh opens the existing workspace without a second POST", async ({
  page,
}) => {
  const data = await setup(page);
  let creates = 0;
  let failedRefresh = false;
  await page.route(base + "/copilot", (route) =>
    route.fulfill({ json: { action: "open_workspace", source: "local" } }),
  );
  await page.route("**/api/v1/workspaces", (route) => {
    creates++;
    data.workspaces.push({
      id: "copilot-new",
      name: "Created Once",
      account_type: "FOP",
      plan: "LITE",
      mcp_enabled: false,
      product_count: 0,
    });
    return route.fulfill({ json: { id: "copilot-new" } });
  });
  await page.route("**/api/v1/auth/me", (route) => {
    if (!failedRefresh) {
      failedRefresh = true;
      return route.fulfill({
        status: 503,
        json: { message: "Temporary session refresh error" },
      });
    }
    return route.fallback();
  });
  const assistant = await open(page);
  await assistant
    .getByRole("button", { name: "Новий простір", exact: true })
    .click();
  const form = page.getByRole("dialog", { name: "Новий робочий простір" });
  await form.getByLabel("Назва", { exact: true }).fill("Created Once");
  await form
    .getByRole("button", { name: "Створити простір", exact: true })
    .click();
  await expect(form.getByRole("alert")).toContainText("Простір уже створено");
  await expect(form.getByLabel("Назва", { exact: true })).toBeDisabled();
  await form
    .getByRole("button", { name: "Відкрити створений простір", exact: true })
    .click();
  await expect(form).not.toBeVisible();
  await expect(page.getByLabel("Робочий простір", { exact: true })).toHaveValue(
    "copilot-new",
  );
  expect(creates).toBe(1);
  expect(
    await page.evaluate(() => localStorage.getItem("active-workspace")),
  ).toBe("copilot-new");
});

test("uncertain creation checks the workspace list instead of silently retrying the write", async ({
  page,
}) => {
  const data = await setup(page);
  let creates = 0;
  await page.route(base + "/copilot", (route) =>
    route.fulfill({ json: { action: "open_workspace", source: "local" } }),
  );
  await page.route("**/api/v1/workspaces", (route) => {
    creates++;
    data.workspaces.push({
      id: "copilot-new",
      name: "Delivered Workspace",
      account_type: "FOP",
      plan: "LITE",
      mcp_enabled: false,
      product_count: 0,
    });
    return route.abort("connectionfailed");
  });
  const assistant = await open(page);
  await assistant
    .getByRole("button", { name: "Новий простір", exact: true })
    .click();
  const form = page.getByRole("dialog", { name: "Новий робочий простір" });
  await form.getByLabel("Назва", { exact: true }).fill("Delivered Workspace");
  await form
    .getByRole("button", { name: "Створити простір", exact: true })
    .click();
  await expect(form.getByRole("alert")).toContainText(
    "Простір міг уже з’явитися",
  );
  await expect(
    form.getByRole("button", { name: "Створити простір", exact: true }),
  ).toHaveCount(0);
  await form
    .locator("form")
    .evaluate((element) => (element as HTMLFormElement).requestSubmit());
  await form
    .getByRole("button", { name: "Оновити список просторів", exact: true })
    .click();
  await expect(form).not.toBeVisible();
  await expect(
    page
      .getByLabel("Робочий простір", { exact: true })
      .getByRole("option", { name: "Delivered Workspace" }),
  ).toHaveCount(1);
  expect(creates).toBe(1);
});

test("Claude tool result changes route; unsafe results never navigate and a failed command can be corrected", async ({
  page,
}) => {
  await setup(page, true);
  let requests = 0;
  await page.route(base + "/copilot", (route) => {
    requests++;
    expect(route.request().postDataJSON().current_route).toBe("products");
    return route.fulfill({
      json:
        requests === 1
          ? {
              action: "navigate",
              source: "claude",
              route: "https://evil.example",
            }
          : { action: "navigate", source: "claude", route: "library" },
    });
  });
  const assistant = await open(page);
  await expect(
    assistant.getByText("Швидкі команди + Claude", { exact: true }),
  ).toBeVisible();
  const input = assistant.getByLabel("Повідомлення помічнику");
  await input.fill("Де прочитати правила платформи?");
  await input.press("Enter");
  await expect(assistant.getByRole("alert")).toContainText(
    "непідтримувану дію",
  );
  await expect(page).toHaveURL(/#products$/);
  await expect(input).toHaveValue("Де прочитати правила платформи?");
  await input.fill("Покажи мені правила цієї платформи");
  await input.press("Enter");
  await expect(page).toHaveURL(/#library$/);
  await expect(assistant.getByRole("log")).toContainText("Відповідь Claude");
  await expect(assistant.getByRole("log")).toContainText(
    "Відкрито розділ «Бібліотека знань»",
  );
});

test("workspace form blocks edits, closing and repeated submission while creation is pending", async ({
  page,
}) => {
  const data = await setup(page);
  let creates = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(base + "/copilot", (route) =>
    route.fulfill({ json: { action: "open_workspace", source: "local" } }),
  );
  await page.route("**/api/v1/workspaces", async (route) => {
    creates++;
    await gate;
    if (creates === 1)
      data.workspaces.push({
        id: "copilot-new",
        name: "Safe Studio",
        account_type: "FOP",
        plan: "LITE",
        mcp_enabled: false,
        product_count: 0,
      });
    await route.fulfill({ json: { id: "copilot-new" } });
  });
  const assistant = await open(page);
  await assistant
    .getByRole("button", { name: "Новий простір", exact: true })
    .click();
  const form = page.getByRole("dialog", { name: "Новий робочий простір" });
  await form.getByLabel("Назва", { exact: true }).fill("Safe Studio");
  await form
    .getByRole("button", { name: "Створити простір", exact: true })
    .click();
  await expect.poll(() => creates).toBe(1);
  await expect(form.getByLabel("Назва", { exact: true })).toBeDisabled();
  await expect(form.getByLabel("Тип акаунту")).toBeDisabled();
  await expect(
    form.getByRole("button", { name: "Закрити", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(form).toBeVisible();
  await form
    .locator("form")
    .evaluate((element) => (element as HTMLFormElement).requestSubmit());
  release();
  await expect(form).not.toBeVisible();
  expect(creates).toBe(1);
});

test("cancel and close prevent delayed responses from executing; a pending request is sent only once", async ({
  page,
}) => {
  await setup(page, true);
  let release!: () => void;
  let completed!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const finished = new Promise<void>((resolve) => {
    completed = resolve;
  });
  let requests = 0;
  await page.route(base + "/copilot", async (route) => {
    requests++;
    await gate;
    await route
      .fulfill({
        json: { action: "navigate", source: "claude", route: "library" },
      })
      .catch(() => {});
    completed();
  });
  const assistant = await open(page);
  const input = assistant.getByLabel("Повідомлення помічнику");
  await input.fill("Допоможи знайти правила");
  await input.press("Enter");
  await expect.poll(() => requests).toBe(1);
  await expect(input).toBeDisabled();
  await expect(
    assistant.getByRole("button", { name: "Каталог", exact: true }),
  ).toBeDisabled();
  await assistant
    .locator("form")
    .evaluate((form) => (form as HTMLFormElement).requestSubmit());
  expect(requests).toBe(1);
  await assistant
    .getByRole("button", { name: "Скасувати запит", exact: true })
    .click();
  await expect(assistant.getByRole("log")).toContainText(
    "Дію помічника не виконано",
  );
  await assistant.getByRole("button", { name: "Закрити помічника" }).click();
  release();
  await finished;
  await open(page);
  await expect(page).toHaveURL(/#products$/);
  await expect(input).toHaveValue("Допоможи знайти правила");
});

test("switching workspace cancels pending actions and resets the conversation", async ({
  page,
}) => {
  await setup(page, true);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requests = 0;
  await page.route(base + "/copilot", async (route) => {
    requests++;
    await gate;
    await route
      .fulfill({ json: { action: "open_workspace", source: "claude" } })
      .catch(() => {});
  });
  const assistant = await open(page);
  await assistant
    .getByLabel("Повідомлення помічнику")
    .fill("Повідомлення попереднього простору");
  await assistant.getByLabel("Повідомлення помічнику").press("Enter");
  await expect.poll(() => requests).toBe(1);
  await page
    .getByLabel("Робочий простір", { exact: true })
    .selectOption("copilot-second");
  release();
  const next = await open(page);
  await expect(next.getByRole("log")).not.toContainText(
    "Повідомлення попереднього простору",
  );
  await expect(next.getByLabel("Повідомлення помічнику")).toHaveValue("");
  await expect(next.getByText("Second Studio", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("dialog", { name: "Новий робочий простір" }),
  ).toHaveCount(0);
});

for (const interruption of ["escape", "close", "navigate"] as const) {
  test(`${interruption} while waiting prevents a late action from changing the page`, async ({
    page,
  }) => {
    await setup(page, true);
    let release!: () => void;
    let complete!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const finished = new Promise<void>((resolve) => {
      complete = resolve;
    });
    let requests = 0;
    await page.route(base + "/copilot", async (route) => {
      requests++;
      await gate;
      await route
        .fulfill({
          json: { action: "navigate", source: "claude", route: "settings" },
        })
        .catch(() => {});
      complete();
    });
    const assistant = await open(page);
    const input = assistant.getByLabel("Повідомлення помічнику");
    await input.fill("Допоможи знайти потрібний розділ");
    await input.press("Enter");
    await expect.poll(() => requests).toBe(1);
    if (interruption === "escape") {
      await expect(
        assistant.getByRole("button", { name: "Скасувати запит", exact: true }),
      ).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(assistant).not.toBeVisible();
    } else if (interruption === "close") {
      await assistant
        .getByRole("button", { name: "Закрити помічника", exact: true })
        .click();
      await expect(assistant).not.toBeVisible();
    } else {
      await page
        .getByRole("navigation", { name: "Основна навігація" })
        .getByRole("button", { name: "Бібліотека знань", exact: true })
        .click();
      await expect(page).toHaveURL(/#library$/);
      await expect(assistant.getByRole("log")).toContainText(
        "Дію помічника не виконано",
      );
    }
    release();
    await finished;
    if (interruption !== "navigate") await open(page);
    await expect(input).toHaveValue("Допоможи знайти потрібний розділ");
    await expect(assistant.getByRole("log")).toContainText(
      "Дію помічника не виконано",
    );
    await expect(page).toHaveURL(
      interruption === "navigate" ? /#library$/ : /#products$/,
    );
  });
}

test("readiness errors recover, keyboard focus works and the mobile panel fits in both themes", async ({
  page,
}) => {
  await setup(page);
  let checks = 0;
  await page.route(base + "/copilot/capabilities", (route) => {
    checks++;
    return checks === 1
      ? route.abort("connectionrefused")
      : route.fulfill({ json: local });
  });
  await page.route(base + "/copilot", (route) =>
    route.fulfill({
      json: {
        action: "reply",
        source: "local",
        message: "Цю команду не розпізнано. Оберіть швидку дію.",
      },
    }),
  );
  await page.getByRole("button", { name: "Відкрити AI-помічника" }).click();
  const assistant = page.getByRole("dialog", { name: "Помічник каталогу" });
  await expect(assistant.getByRole("alert")).toContainText(
    "Немає зв’язку із сервером",
  );
  await assistant.getByLabel("Повідомлення помічнику").fill("Допомога");
  await assistant.getByRole("button", { name: "Повторити перевірку" }).click();
  await expect(
    assistant.getByRole("button", { name: "Надіслати повідомлення" }),
  ).toBeEnabled();
  await assistant.getByLabel("Повідомлення помічнику").press("Escape");
  await expect(assistant).not.toBeVisible();
  await expect(
    page.getByRole("button", { name: "Відкрити AI-помічника" }),
  ).toBeFocused();
  await open(page);
  await page.screenshot({
    path: artifact("phase6-copilot-light.png"),
    animations: "disabled",
  });
  await assistant.getByRole("button", { name: "Закрити помічника" }).click();
  await page.getByRole("button", { name: "Увімкнути темну тему" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const bounds = await assistant.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(844);
  await page.screenshot({
    path: artifact("phase6-copilot-mobile-dark.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 844, height: 390 });
  await assistant
    .getByRole("button", { name: "Надіслати повідомлення" })
    .click();
  await expect(assistant.getByRole("log")).toContainText(
    "Цю команду не розпізнано",
  );
  const landscape = await assistant.boundingBox();
  expect(landscape!.y).toBeGreaterThanOrEqual(0);
  expect(landscape!.y + landscape!.height).toBeLessThanOrEqual(390);
});
