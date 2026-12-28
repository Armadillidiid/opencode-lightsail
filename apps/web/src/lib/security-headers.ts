/**
 * Canonical CSP and security headers for the hosted frontend.
 *
 * - Development/preview: applied by `vite.config.ts` through Vite's
 *   `server.headers` and `preview.headers` options.
 * - Build artifact: `vite.config.ts` emits `dist/_headers` from
 *   `createStaticHostingHeaders` for static hosts that consume the `_headers`
 *   format (Cloudflare Pages, Netlify).
 * - Build verification: `scripts/verify-production-headers.ts` rejects a
 *   missing or stale `dist/_headers`, starts Vite preview against the built
 *   output, and fails the build if HTML or assets lack these headers or if
 *   `index.html` contains CSP-blocked inline script/style.
 * - Production hosting: any chosen web host/CDN serving `apps/web/dist` MUST
 *   apply these same headers to HTML and asset responses; a host without
 *   `_headers` support must configure these values from this module.
 *   `frame-ancestors` cannot be enforced from an `index.html` meta tag, so it
 *   must be a real HTTP header. Keep this module as the single source of truth
 *   for the deployed policy.
 */

import {
  DefaultDevWebOrigins,
  LoopbackConnectorConnectSource,
} from "@opencode-bazook/contracts";

export type WebSecurityEnvironment = "development" | "production";

export interface WebSecurityOptions {
  /**
   * Explicit dev-origin allowlist. Omit to use the shared dev defaults in
   * development and no dev origins in production. Pass an empty list to omit
   * dev origins in development as well.
   */
  readonly devOrigins?: ReadonlyArray<string>;
}

export const LOOPBACK_CONNECTOR_CONNECT_SOURCE = LoopbackConnectorConnectSource;

const toWebSocketOrigin = (origin: string): string =>
  origin.replace(/^http(s?):/, "ws$1:");

export const createContentSecurityPolicy = (
  environment: WebSecurityEnvironment = "production",
  options: WebSecurityOptions = {},
): string => {
  const development = environment === "development";
  const devOrigins =
    options.devOrigins ?? (development ? DefaultDevWebOrigins : []);
  const devSocketOrigins = development ? devOrigins.map(toWebSocketOrigin) : [];
  const connectSources = [
    "'self'",
    LOOPBACK_CONNECTOR_CONNECT_SOURCE,
    ...devOrigins,
    ...devSocketOrigins,
  ];
  const directives = [
    "default-src 'self'",
    ...(development ? ["script-src 'self' 'unsafe-inline'"] : []),
    ...(development ? ["style-src 'self' 'unsafe-inline'"] : []),
    `connect-src ${connectSources.join(" ")}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ];
  return directives.join("; ");
};

export const createSecurityHeaders = (
  environment: WebSecurityEnvironment = "production",
  options: WebSecurityOptions = {},
): Record<string, string> => ({
  "Content-Security-Policy": createContentSecurityPolicy(environment, options),
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
});

/**
 * Render a static hosting `_headers` file that applies the security headers to
 * every path in the deployment.
 */
export const createStaticHostingHeaders = (
  environment: WebSecurityEnvironment = "production",
  options: WebSecurityOptions = {},
): string => {
  const headers = createSecurityHeaders(environment, options);
  const lines = Object.entries(headers).map(
    ([name, value]) => `  ${name}: ${value}`,
  );
  return `/*\n${lines.join("\n")}\n`;
};
