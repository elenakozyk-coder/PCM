// Separate disposable databases keep each real-registration suite below the
// application's unchanged per-IP limit. No auth/rate-limit bypass is installed.
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";

const frontend = fileURLToPath(new URL("../", import.meta.url));
const runtime = path.resolve(frontend, "../.runtime");
const cli = path.join(frontend, "node_modules/@playwright/test/cli.js");
mkdirSync(runtime, { recursive: true });
let failed = false;
for (const suite of ["enterprise-ui", "inventory-ui", "exchange-ui", "openrouter-ai"]) {
  const database = path.join(runtime, `browser-${suite}-${randomUUID()}.db`);
  const result = spawnSync(
    process.execPath,
    [
      cli,
      "test",
      `e2e/${suite}.spec.ts`,
      "--reporter=line,json",
      `--output=test-results/${suite}`,
    ],
    {
      cwd: frontend,
      stdio: "inherit",
      env: {
        ...process.env,
        PCM_E2E_MANAGED_SERVER: "1",
        PCM_E2E_BASE_URL: "http://127.0.0.1:8001",
        PUBLIC_URL: "http://127.0.0.1:8001",
        ENVIRONMENT: "local",
        DATABASE_URL: `sqlite:///${database.replaceAll("\\", "/")}`,
        RUN_WORKERS: "false",
        BILLING_ENABLED: "false",
        SECURITY_NOTIFICATIONS_ENABLED: "false",
        GOOGLE_APPLICATION_CREDENTIALS: "",
        PLAYWRIGHT_JSON_OUTPUT_FILE: path.join(
          runtime,
          `${suite}-results.json`,
        ),
      },
    },
  );
  if (result.error) console.error(result.error.message);
  if (result.error || result.status !== 0) failed = true;
}
process.exitCode = failed ? 1 : 0;
