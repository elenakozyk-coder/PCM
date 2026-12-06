import { defineConfig } from "@playwright/test";
import { fileURLToPath } from "node:url";

export default defineConfig({
  testDir: "./e2e",
  timeout: 60000,
  workers: 1,
  webServer:
    process.env.PCM_E2E_MANAGED_SERVER === "1"
      ? {
          command:
            "python -m uvicorn app.main:app --host 127.0.0.1 --port 8001",
          cwd: fileURLToPath(new URL("..", import.meta.url)),
          url: "http://127.0.0.1:8001/api/health",
          reuseExistingServer: false,
          timeout: 60000,
        }
      : undefined,
  use: {
    baseURL: process.env.PCM_E2E_BASE_URL || "http://127.0.0.1:8000",
    browserName: "chromium",
    channel: process.env.CI ? undefined : "msedge",
    headless: true,
    viewport: { width: 1440, height: 1000 },
  },
});
