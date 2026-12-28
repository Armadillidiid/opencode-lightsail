import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import packageJson from "./package.json" with { type: "json" };

// Externalize every runtime dependency declared by the manifest; dev-only
// workspace packages such as contracts stay bundled into the bin.
const runtimeDependencies = Object.keys(packageJson.dependencies);

const external = [
  ...builtinModules,
  ...builtinModules.map((name) => "node:" + name),
  ...runtimeDependencies,
];

export default defineConfig({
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
