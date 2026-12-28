/**
 * Canonical CSP and security headers for the hosted web app.
 *
 * - Development/preview: applied by `vite.config.ts` through Vite's
 *   `server.headers` and `preview.headers` options.
 * - Production hosting: the web host/CDN serving `apps/web/dist` MUST apply
 *   these same headers to HTML and asset responses. `frame-ancestors` cannot be
 *   enforced from an `index.html` meta tag, so it must be a real HTTP header.
 *   Keep this module as the single source of truth for the deployed policy.
 */

export type WebSecurityEnvironment = "development" | "production";

export const LOOPBACK_CONNECTOR_CONNECT_SOURCE = "http://127.0.0.1:*";

export const DEV_WEB_ORIGINS = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
] as const;

export const DEV_WEB_SOCKET_ORIGINS = [
  "ws://localhost:3000",
  "ws://127.0.0.1:3000",
] as const;

export const createContentSecurityPolicy = (
  environment: WebSecurityEnvironment = "production",
): string => {
  const development = environment === "development";
  const connectSources = [
    "'self'",
    LOOPBACK_CONNECTOR_CONNECT_SOURCE,
    ...(development ? [...DEV_WEB_ORIGINS, ...DEV_WEB_SOCKET_ORIGINS] : []),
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
): Record<string, string> => ({
  "Content-Security-Policy": createContentSecurityPolicy(environment),
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
});
