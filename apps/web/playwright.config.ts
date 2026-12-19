import { defineConfig, devices } from "@playwright/test";

// Runs only against a deployed Vercel URL (R16): STAGING_URL is required, nothing starts locally.
const baseURL = process.env.STAGING_URL;
if (!baseURL) throw new Error("Set STAGING_URL to the Vercel staging deployment.");

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  retries: 1,
  reporter: [["list"], ["json", { outputFile: "e2e-results.json" }]],
  use: {
    baseURL,
    extraHTTPHeaders: process.env.VERCEL_BYPASS ? { "x-vercel-protection-bypass": process.env.VERCEL_BYPASS } : {},
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"], viewport: { width: 360, height: 780 } } },
  ],
});
