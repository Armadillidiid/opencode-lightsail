import { cp, rm } from "node:fs/promises";
import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import packageJson from "./package.json" with { type: "json" };

// Externalize every runtime dependency declared by the manifest; dev-only
// workspace packages such as contracts stay bundled into the bin.
const runtimeDependencies = Object.keys(packageJson.dependencies);

const external = [
  ...builtinModules,
  ...builtinModules.map((name) => "node:" + name),
  ...runtimeDependencies,
];

const infraAssetsSource = fileURLToPath(
  new URL("../../packages/infra/assets", import.meta.url),
);
const infraAssetsTarget = fileURLToPath(
  new URL("./dist/infra/assets", import.meta.url),
);

const copyInfraAssets = (): Plugin => ({
  name: "copy-infra-assets",
  apply: "build",
  async closeBundle() {
    await rm(infraAssetsTarget, { recursive: true, force: true });
    await cp(infraAssetsSource, infraAssetsTarget, { recursive: true });
  },
});

export default defineConfig({
  plugins: [copyInfraAssets()],
  define: {
    __CONNECTOR_VERSION__: JSON.stringify(packageJson.version),
  },
  build: {
    target: "node24",
    outDir: "dist",
    emptyOutDir: true,
    minify: false,
    sourcemap: false,
    ssr: true,
    rolldownOptions: {
      input: {
        cli: fileURLToPath(new URL("./src/main.ts", import.meta.url)),
        index: fileURLToPath(new URL("./src/cli.ts", import.meta.url)),
      },
      external,
      output: {
        entryFileNames: "[name].mjs",
        chunkFileNames: "chunks/[name]-[hash].mjs",
        format: "es",
      },
    },
  },
});
