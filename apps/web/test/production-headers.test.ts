import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  findProductionHtmlViolations,
  verifyProductionHeaders,
} from "../scripts/verify-production-headers.ts";

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tempParent = existsSync("/tmp/opencode") ? "/tmp/opencode" : tmpdir();
const tempRoot = mkdtempSync(join(tempParent, "web-production-headers-"));
const outDir = join(tempRoot, "dist");

describe("production web security headers", () => {
  beforeAll(async () => {
    await build({
      root: webRoot,
      mode: "production",
      logLevel: "silent",
      build: { outDir, emptyOutDir: true },
    });
  }, 120_000);

  afterAll(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("rejects inline scripts, styles, and event handlers in built HTML", () => {
    expect(
      findProductionHtmlViolations(`<script>alert(1)</script>`),
    ).not.toEqual([]);
    expect(
      findProductionHtmlViolations(`<div style="color:red"></div>`),
    ).not.toEqual([]);
    expect(
      findProductionHtmlViolations(`<button onclick="run()"></button>`),
    ).not.toEqual([]);
    expect(
      findProductionHtmlViolations(
        `<script type="module" src="/assets/app.js"></script>`,
      ),
    ).toEqual([]);
  });

  it("serves required production headers on HTML and built assets", async () => {
    const checked = await verifyProductionHeaders(outDir);

    expect(checked).toContain("/");
    expect(checked).toContain("/connect");
    expect(checked.some((path) => path.endsWith(".js"))).toBe(true);
    expect(checked.some((path) => path.endsWith(".css"))).toBe(true);
    const hostingHeaders = readFileSync(join(outDir, "_headers"), "utf8");
    expect(hostingHeaders).toContain("Content-Security-Policy: ");
    expect(hostingHeaders).toContain("frame-ancestors 'none'");
    expect(hostingHeaders).toContain("X-Frame-Options: DENY");
  });
});
