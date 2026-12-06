import { test, expect } from "@playwright/test";
import {artifact} from "./artifacts";

test("subscription selection, MCP persistence, confirmation, history and downgrade limits", async ({
  page,
}) => {
  let workspace = {
    id: "billing-ui",
    name: "Команда Commerce",
    account_type: "Company",
    plan: "LITE",
    mcp_enabled: false,
    product_count: 2400,
  };
  let current = {
    plan: "LITE",
    mcp_enabled: false,
    used: 2400,
    sku_limit: 5000,
    sku_remaining: 2600,
    utilization_percent: 48,
    managers_used: 1,
    managers_limit: 1,
    monthly_price: 19,
    currency: "EUR",
    billing_interval: "month",
    billing_mode: "beta",
    payment_connected: false,
    can_manage: true,
    readonly_reason: null,
  };
  const changes: Record<string, unknown>[] = [];
  const writes: Record<string, unknown>[] = [];
  await page.route("**/api/v1/auth/me", (route) =>
    route.fulfill({
      json: {
        user: {
          id: "billing-owner",
          email: "owner@example.com",
          name: "Власник",
          is_guest: false,
          onboarded: true,
          expires_at: null,
        },
        workspaces: [workspace],
      },
    }),
  );
  await page.route(
    "**/api/v1/workspaces/billing-ui/subscription/history",
    (route) => route.fulfill({ json: changes }),
  );
  await page.route(
    "**/api/v1/workspaces/billing-ui/subscription",
    async (route) => {
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON();
        writes.push(body);
        const previous = current;
        current = {
          ...current,
          plan: body.plan,
          mcp_enabled: body.mcp_enabled,
          sku_limit: 12000,
          sku_remaining: 9600,
          utilization_percent: 20,
          managers_limit: 3,
          monthly_price: 29,
        };
        workspace = {
          ...workspace,
          plan: body.plan,
          mcp_enabled: body.mcp_enabled,
        };
        changes.unshift({
          id: "change-1",
          created_at: new Date().toISOString(),
          actor_id: "billing-owner",
          previous_plan: previous.plan,
          plan: current.plan,
          previous_mcp_enabled: previous.mcp_enabled,
          mcp_enabled: current.mcp_enabled,
          message: "Бета: кошти не списано",
        });
      }
      await route.fulfill({ json: current });
    },
  );
  await page.goto("/#billing");
  await expect(
    page.getByRole("heading", { name: "План для вашого масштабу" }),
  ).toBeVisible();
  for (const price of ["€19", "€29", "€49"])
    await expect(page.getByText(price, { exact: true })).toBeVisible();
  await expect(
    page
      .getByRole("article", { name: "LITE" })
      .getByRole("button", { name: "Поточний тариф" }),
  ).toBeDisabled();
  await page.getByRole("checkbox", { name: "Додати MCP до STANDARD" }).check();
  await page.getByRole("button", { name: "Обрати STANDARD" }).click();
  const modal = page.getByRole("dialog", {
    name: "Підтвердьте зміну підписки",
  });
  await expect(modal).toBeVisible();
  await expect(modal).toContainText("Кошти не списуються");
  expect(writes).toHaveLength(0);
  await modal
    .getByRole("button", { name: "Застосувати в бета-режимі" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Ваш тариф: STANDARD" }),
  ).toBeVisible();
  expect(writes).toEqual([
    {
      plan: "STANDARD",
      mcp_enabled: true,
      expected_plan: "LITE",
      expected_mcp_enabled: false,
    },
  ]);
  await expect(
    page.getByRole("region", { name: "Історія підписки" }),
  ).toContainText("Увімкнено");
  await page.reload();
  await expect(
    page.getByRole("checkbox", { name: "Додати MCP до STANDARD" }),
  ).toBeChecked();
  await expect(
    page
      .getByRole("article", { name: "STANDARD" })
      .getByRole("button", { name: "Поточний тариф" }),
  ).toBeDisabled();
  current = {
    ...current,
    used: 6000,
    sku_remaining: 6000,
    utilization_percent: 50,
  };
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Обрати LITE" }),
  ).toBeDisabled();
  await expect(page.getByRole("article", { name: "LITE" })).toContainText(
    "Зараз 6",
  );
  await page.screenshot({
    path: artifact("phase2-billing-desktop.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: artifact("phase2-billing-mobile.png"),
    fullPage: true,
  });
});
