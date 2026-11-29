import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "platform-workspace.spec.ts",
  workers: 1,
  timeout: 120_000,
  reporter: [["list"], ["html", { outputFolder: "test-results/platform-workspace-report", open: "never" }]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:5173",
    actionTimeout: 12_000,
    trace: "retain-on-failure",
    timezoneId: "Asia/Riyadh",
  },
  projects: [{ name: "chromium-platform", use: { ...devices["Desktop Chrome"] } }],
});
