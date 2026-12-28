import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const runtimeDependencies = [
  "@clack/prompts",
  "@effect/platform-node",
  "effect",
];

const external = [
  ...builtinModules,
  ...builtinModules.map((name) => "node:" + name),
  ...runtimeDependencies,
];

export default defineConfig({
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
