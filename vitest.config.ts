import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["frontend/src/**/*.test.ts"],
    exclude: ["frontend/e2e/**", "node_modules/**"],
    environment: "node",
  },
});
