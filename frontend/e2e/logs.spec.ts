import { test, expect, type Page } from "@playwright/test";
import { artifact } from "./artifacts";
import type { Log } from "../src/types";

const logs: Log[] = Array.from({ length: 53 }, (_, index) => {
  const status =
    ["success", "missing", "error", "pending", "unknown"][index] || "success";
  return {
    id: `event-${index}`,
    status,
    tone: ["missing", "error", "unknown"].includes(status)
      ? "attention"
      : status === "success"
        ? "success"
        : "pending",
    destination: index < 5 ? "prom" : "catalog",
    created_at: `2026-10-${index < 5 ? "17" : "16"}T12:00:00Z`,
    message:
      [
        "Синхронізовано",
        "Відсутні дані: вага",
        "не шукає в фоксі",
        "Імпорт прийнято",
        "чому пропустила? Перевірте доставку",
      ][index] || "Зміни збережено",
    snapshot: {
      sku: `000${index}`,
      barcode: "0001234567890123",
      title: index === 0 ? "Подовжувач 3 розетки, 3 м" : "Товар " + index,
      height_cm: "0",
      width_cm: "8.5",
      length_cm: "25",
      weight_kg: index === 1 ? null : "0.45",
    },
  };
});

async function journal(page: Page, failFirst = false) {
  let loads = 0;
  const queries: URLSearchParams[] = [];
  await page.route("**/api/v1/auth/me", (route) =>
    route.fulfill({
      json: {
        user: {
          id: "log-owner",
          name: "Ірина",
          email: "owner@example.com",
          is_guest: false,
          onboarded: true,
          expires_at: null,
        },
        workspaces: [
          {
            id: "log-ui",
            name: "Everyday Studio",
            account_type: "Company",
            plan: "STANDARD",
            mcp_enabled: false,
            product_count: 53,
          },
        ],
      },
    }),
  );
  await page.route("**/api/v1/workspaces/log-ui/logs/page?*", (route) => {
    loads++;
    if (loads === 1 && failFirst)
      return route.fulfill({
        status: 503,
        json: { message: "Журнал тимчасово недоступний" },
      });
    const params = new URL(route.request().url()).searchParams;
    queries.push(params);
    const base = logs.filter(
      (log) =>
        (!params.get("destination") ||
          params.get("destination") === log.destination) &&
        (!params.get("q") ||
          [
            log.snapshot.sku,
            log.snapshot.barcode,
            log.snapshot.title,
            log.message,
          ].some((value) =>
            value?.toLowerCase().includes(params.get("q")!.toLowerCase()),
          )) &&
        (!params.get("date_from") ||
          log.created_at.slice(0, 10) >= params.get("date_from")!) &&
        (!params.get("date_to") ||
          log.created_at.slice(0, 10) <= params.get("date_to")!),
    );
    const counts = {
      total: base.length,
      success: base.filter((log) => log.tone === "success").length,
      attention: base.filter((log) => log.tone === "attention").length,
      pending: base.filter((log) => log.tone === "pending").length,
    };
    const status = params.get("status");
    const filtered = base.filter((log) =>
      !status || ["success", "attention", "pending"].includes(status)
        ? !status || log.tone === status
        : log.status === status,
    );
    const offset = Number(params.get("offset") || 0);
    return route.fulfill({
      json: {
        items: filtered.slice(offset, offset + 50),
        total: filtered.length,
        counts,
        offset,
        limit: 50,
        export_limit: 10000,
      },
    });
  });
  await page.goto("/#logs");
  return { queries };
}

test("journal colors, pagination, filters and complete filtered downloads", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const { queries } = await journal(page);
  await expect(page.getByTestId("log-count-success")).toHaveText("49");
  await expect(page.getByTestId("log-count-attention")).toHaveText("3");
  await expect(page.getByTestId("log-count-pending")).toHaveText("1");
  await expect(page.getByTestId("log-row-event-0")).toHaveClass(/log-success/);
  await expect(page.getByTestId("log-row-event-1")).toHaveClass(/log-error/);
  await expect(page.getByTestId("log-row-event-1")).toContainText(
    "Неповні дані",
  );
  await expect(page.getByTestId("log-row-event-2")).toContainText(
    "не шукає в фоксі",
  );
  await expect(
    page.getByRole("columnheader", { name: "ВИСОТА, СМ" }),
  ).toBeVisible();
  await expect(page.getByTestId("log-row-event-0")).toContainText(
    "0001234567890123",
  );
  await expect(page.getByText("1–50 із 53", { exact: true })).toBeVisible();
  await page.screenshot({
    path: artifact("phase4-logs-desktop.png"),
    animations: "disabled",
    fullPage: false,
  });
  await page.getByRole("button", { name: "Наступна сторінка журналу" }).click();
  await expect(page.getByText("51–53 із 53", { exact: true })).toBeVisible();
  await expect(page.locator("tbody tr")).toHaveCount(3);
  await page.getByLabel("Статус", { exact: true }).selectOption("attention");
  await expect(page.locator("tbody tr")).toHaveCount(3);
  await expect(page.getByTestId("log-row-event-4")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Попередня сторінка журналу" }),
  ).toBeDisabled();
  await page.getByLabel("Канал", { exact: true }).selectOption("prom");
  await page.getByLabel("Від (UTC)").fill("2026-10-17");
  await page.getByLabel("До (UTC)").fill("2026-10-17");
  await page.getByLabel("Пошук у журналі").fill("фоксі");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  const exports: URLSearchParams[] = [];
  await page.route("**/api/v1/workspaces/log-ui/logs/export/*?*", (route) => {
    exports.push(new URL(route.request().url()).searchParams);
    return route.fulfill({
      contentType: "text/csv; charset=utf-8",
      body: "Артикул,Статус\n0002,Помилка",
    });
  });
  const file = page.waitForEvent("download");
  await page.getByRole("button", { name: "Експорт CSV" }).click();
  expect((await file).suggestedFilename()).toMatch(
    /^SKU-PRIM-Log-\d{4}-\d{2}-\d{2}\.csv$/,
  );
  expect(Object.fromEntries(exports[0])).toEqual({
    q: "фоксі",
    status: "attention",
    destination: "prom",
    date_from: "2026-10-17",
    date_to: "2026-10-17",
  });
  expect(exports[0].has("offset")).toBe(false);
  await page.getByRole("button", { name: "Скинути фільтри" }).click();
  await expect(page.getByText("1–50 із 53", { exact: true })).toBeVisible();
  await page.getByLabel("Пошук у журналі").fill("відсутній-артикул");
  await expect(
    page.getByRole("heading", { name: "Записів не знайдено" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Експорт Excel" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Скинути фільтри" }).click();
  await expect(page.getByTestId("log-count-attention")).toHaveText("3");
  await page.getByRole("button", { name: "Увімкнути темну тему" }).click();
  await page.screenshot({
    path: artifact("phase4-logs-dark.png"),
    animations: "disabled",
    fullPage: false,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(async () => (await page.locator(".sidebar").boundingBox())?.x)
    .toBeLessThan(-240);
  await expect(
    page.getByRole("button", { name: "Експорт Excel" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: artifact("phase4-logs-mobile.png"),
    animations: "disabled",
    fullPage: false,
  });
  expect(queries.some((params) => params.get("offset") === "50")).toBe(true);
  expect(errors).toEqual([]);
});

test("journal request recovery, date validation and download failures", async ({
  page,
}) => {
  await journal(page, true);
  await expect(page.getByRole("alert")).toContainText(
    "Журнал тимчасово недоступний",
  );
  await page.getByRole("button", { name: "Повторити", exact: true }).click();
  await expect(page.getByTestId("log-count-success")).toHaveText("49");
  await page.getByLabel("Від (UTC)").fill("2026-10-18");
  await page.getByLabel("До (UTC)").fill("2026-10-17");
  await expect(page.getByRole("alert")).toContainText("Початкова дата");
  await expect(
    page.getByRole("button", { name: "Експорт Excel" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Скинути фільтри" }).click();
  await expect(page.getByTestId("log-count-success")).toHaveText("49");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/api/v1/workspaces/log-ui/logs/export/xlsx?*",
    async (route) => {
      await gate;
      await route.fulfill({
        status: 503,
        json: { message: "Не вдалося сформувати звіт" },
      });
    },
  );
  await page.getByRole("button", { name: "Експорт Excel" }).click();
  await expect(
    page.getByRole("button", { name: "Експорт CSV" }),
  ).toBeDisabled();
  release();
  await expect(
    page.getByText("Не вдалося сформувати звіт", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Експорт Excel" }),
  ).toBeEnabled();
});
