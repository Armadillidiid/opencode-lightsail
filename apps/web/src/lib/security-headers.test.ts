import { describe, expect, it } from "vitest";
import {
  LOOPBACK_CONNECTOR_CONNECT_SOURCE,
  createContentSecurityPolicy,
  createSecurityHeaders,
  createStaticHostingHeaders,
} from "./security-headers.ts";

const directive = (policy: string, name: string): string | undefined =>
  policy
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(name + " "));

describe("security headers", () => {
  it("builds the production CSP with loopback connector access only", () => {
    const policy = createContentSecurityPolicy("production");
    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain(
      "connect-src 'self' " + LOOPBACK_CONNECTOR_CONNECT_SOURCE,
    );
    expect(directive(policy, "connect-src")).toBe(
      "connect-src 'self' http://127.0.0.1:*",
    );
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("base-uri 'self'");
    expect(policy).toContain("form-action 'self'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).not.toContain("unsafe-inline");
    expect(policy).not.toContain("localhost");
    expect(policy).not.toContain("ws://");
  });

  it("adds explicit dev origins and HMR websocket allowances in development", () => {
    const policy = createContentSecurityPolicy("development");
    expect(directive(policy, "connect-src")).toBe(
      "connect-src 'self' http://127.0.0.1:* http://localhost:3000 http://127.0.0.1:3000 ws://localhost:3000 ws://127.0.0.1:3000",
    );
    expect(directive(policy, "script-src")).toBe(
      "script-src 'self' 'unsafe-inline'",
    );
    expect(directive(policy, "style-src")).toBe(
      "style-src 'self' 'unsafe-inline'",
    );
  });

  it("uses explicit dev origins in development and production CSP", () => {
    const development = createContentSecurityPolicy("development", {
      devOrigins: ["https://dev.example.com"],
    });
    expect(directive(development, "connect-src")).toBe(
      "connect-src 'self' http://127.0.0.1:* https://dev.example.com wss://dev.example.com",
    );

    const production = createContentSecurityPolicy("production", {
      devOrigins: ["http://localhost:5173"],
    });
    expect(directive(production, "connect-src")).toBe(
      "connect-src 'self' http://127.0.0.1:* http://localhost:5173",
    );
  });

  it("omits dev origins in development when given an empty explicit list", () => {
    const policy = createContentSecurityPolicy("development", {
      devOrigins: [],
    });
    expect(directive(policy, "connect-src")).toBe(
      "connect-src 'self' http://127.0.0.1:*",
    );
  });

  it("returns all required response headers", () => {
    const headers = createSecurityHeaders("production");
    expect(headers["Content-Security-Policy"]).toBe(
      createContentSecurityPolicy("production"),
    );
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["X-Frame-Options"]).toBe("DENY");
  });

  it("renders a _headers artifact from the production headers", () => {
    const headers = createSecurityHeaders("production");
    const artifact = createStaticHostingHeaders("production");
    expect(artifact).toBe(
      "/*\n" +
        Object.entries(headers)
          .map(([name, value]) => `  ${name}: ${value}\n`)
          .join(""),
    );
    expect(artifact).toContain("Content-Security-Policy: ");
    expect(artifact).toContain("frame-ancestors 'none'");
    expect(artifact).toContain("X-Content-Type-Options: nosniff");
    expect(artifact).toContain(
      "Referrer-Policy: strict-origin-when-cross-origin",
    );
    expect(artifact).toContain("X-Frame-Options: DENY");
    expect(artifact).not.toContain("unsafe-inline");
  });
});
