import { fileURLToPath } from "node:url";
import { defineConfig, configDefaults } from "vitest/config";

// Playwright specs in e2e/ run against Vercel staging (docs/12), not under vitest.
// Several tests reset modules and import the app's data layer cold; under a full parallel run that can pass 5 s.
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
      "server-only": fileURLToPath(new URL("./test/serverOnlyStub.ts", import.meta.url)),
    },
  },
  test: { exclude: [...configDefaults.exclude, "e2e/**"], testTimeout: 30_000 },
});
