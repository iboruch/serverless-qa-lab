import { defineConfig } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";

// The API URL comes from the deployed stack, or from API_URL.
const outputs = existsSync("cdk-outputs.json") ? JSON.parse(readFileSync("cdk-outputs.json", "utf8")).OrdersLabStack : {};

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: process.env.API_URL ?? outputs.ApiUrl,
    extraHTTPHeaders: { "content-type": "application/json" },
    trace: "retain-on-failure",
  },
});
