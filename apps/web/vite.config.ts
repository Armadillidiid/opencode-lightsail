import { defineConfig } from "vite";
import { devtools } from "@tanstack/devtools-vite";

import { tanstackRouter } from "@tanstack/router-plugin/vite";

import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { createSecurityHeaders } from "./src/lib/security-headers.ts";

const config = defineConfig({
  resolve: { tsconfigPaths: true },
  plugins: [
    devtools(),
    tailwindcss(),
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    viteReact(),
  ],
  // Production hosting must apply the same production headers (see
  // src/lib/security-headers.ts) in front of the built dist/ directory.
  server: {
    headers: createSecurityHeaders("development"),
  },
  preview: {
    headers: createSecurityHeaders("production"),
  },
});

export default config;
