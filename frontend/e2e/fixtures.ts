import { test as base, expect } from "@playwright/test";

export const test = base.extend({
  page: async ({ page }, use) => {
    await page.addInitScript(() => {
      if (location.protocol !== "file:")
        sessionStorage.setItem("pcm_beta_unlocked", "true");
    });
    await use(page);
  },
});

export { expect };
