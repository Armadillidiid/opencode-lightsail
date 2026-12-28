import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Result } from "effect";
import {
  ConnectorDevOriginsEnvName,
  parseOriginList,
} from "@opencode-bazook/contracts";
import { defineConfig, loadEnv } from "vite";
import { devtools } from "@tanstack/devtools-vite";

import { tanstackRouter } from "@tanstack/router-plugin/vite";

import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import {
  createSecurityHeaders,
  type WebSecurityOptions,
} from "./src/lib/security-headers.ts";

const webRoot = dirname(fileURLToPath(import.meta.url));

const readDevOrigins = (mode: string): ReadonlyArray<string> | undefined => {
  const env: Readonly<Record<string, string | undefined>> = loadEnv(
    mode,
    webRoot,
    "",
  );
  const raw = env[ConnectorDevOriginsEnvName];
  if (raw === undefined) {
    return undefined;
  }
  const parsed = parseOriginList(raw);
  if (Result.isFailure(parsed)) {
    throw new Error(
      ConnectorDevOriginsEnvName +
        " must be a comma-separated list of exact absolute http(s) origins without path, query, fragment, credentials, or wildcard",
    );
  }
  return parsed.success;
};

const config = defineConfig(({ mode }) => {
  const devOrigins = readDevOrigins(mode);
  const securityOptions: WebSecurityOptions =
    devOrigins === undefined ? {} : { devOrigins };
  return {
    resolve: { tsconfigPaths: true },
    plugins: [
      devtools(),
      tailwindcss(),
      tanstackRouter({ target: "react", autoCodeSplitting: true }),
      viteReact(),
    ],
    // Preview enforces the production headers locally and build verifies
    // them over HTTP. The chosen production host/CDN must apply the same
    // headers (see src/lib/security-headers.ts) in front of the built dist/.
    server: {
      headers: createSecurityHeaders("development", securityOptions),
    },
    preview: {
      headers: createSecurityHeaders("production", securityOptions),
    },
  };
});

export default config;
