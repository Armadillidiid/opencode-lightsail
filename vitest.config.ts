import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["**/*.test.ts"],
    exclude: ["node_modules", "cdk.out"],
    setupFiles: ["./test/setup.ts"],
    testTimeout: 120_000,
  },
});
