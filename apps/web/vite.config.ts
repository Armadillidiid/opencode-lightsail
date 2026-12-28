import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { devtools } from "@tanstack/devtools-vite";

import { tanstackRouter } from "@tanstack/router-plugin/vite";

import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import {
  createSecurityHeaders,
  createStaticHostingHeaders,
  type WebSecurityOptions,
} from "./src/lib/security-headers.ts";
import { readWebSecurityOptions } from "./web-security-config.ts";

const webRoot = dirname(fileURLToPath(import.meta.url));

const emitHostingHeaders = (options: WebSecurityOptions): Plugin => ({
  name: "emit-hosting-headers",
  apply: "build",
  generateBundle() {
    this.emitFile({
      type: "asset",
      fileName: "_headers",
      source: createStaticHostingHeaders("production", options),
    });
  },
});

const config = defineConfig(({ mode }) => {
  const securityOptions = readWebSecurityOptions(mode, webRoot);
  return {
    resolve: { tsconfigPaths: true },
    plugins: [
      devtools(),
      tailwindcss(),
      tanstackRouter({ target: "react", autoCodeSplitting: true }),
      viteReact(),
      emitHostingHeaders(securityOptions),
    ],
    // Preview enforces the production headers locally, build emits dist/_headers
    // and verifies both the artifact and live preview responses over HTTP. The
    // chosen production host/CDN must apply the same headers (see
    // src/lib/security-headers.ts) in front of the built dist/.
    server: {
      headers: createSecurityHeaders("development", securityOptions),
    },
    preview: {
      headers: createSecurityHeaders("production", securityOptions),
    },
  };
});

export default config;
