import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { randomUUID } from "node:crypto";

export async function account(page: Page) {
  const password = "Enterprise-UI-test-42!";
  const response = await page.request.post("/api/auth/register", {
    data: {
      email: `enterprise-${randomUUID()}@example.com`,
      password,
      confirm_password: password,
      full_name: "Ірина Коваленко",
      account_type: "Company",
      workspace_name: "Northline Studio",
    },
  });
  expect(response.status()).toBe(201);
  await page.request.post("/api/v1/auth/onboarding/complete");
  return response.json();
}
