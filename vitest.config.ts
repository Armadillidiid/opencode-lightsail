import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const repositoryRoot = fileURLToPath(new URL(".", import.meta.url));

const excluded = [
  "**/node_modules/**",
  "**/cdk.out/**",
  ".opencode/references/**",
];

const webDomTestInclude = [
  "apps/web/src/components/typed-confirm-dialog.test.ts",
  "apps/web/src/features/deployments/*-interactions.test.ts",
];

export default defineConfig({
  root: repositoryRoot,
  test: {
    exclude: excluded,
    testTimeout: 120_000,
    projects: [
      {
        extends: true,
        test: {
          name: "server",
          environment: "node",
          include: ["apps/server/**/*.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "web-node",
          environment: "node",
          include: ["apps/web/**/*.test.ts"],
          exclude: [...excluded, ...webDomTestInclude],
        },
      },
      {
        extends: true,
        test: {
          name: "web-happy-dom",
          environment: "happy-dom",
          include: webDomTestInclude,
        },
      },
      {
        extends: true,
        test: {
          name: "contracts",
          environment: "node",
          include: ["packages/contracts/**/*.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "client-runtime",
          environment: "node",
          include: ["packages/client-runtime/**/*.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "infra",
          environment: "node",
          include: ["packages/infra/**/*.test.ts"],
        },
      },
    ],
  },
});
