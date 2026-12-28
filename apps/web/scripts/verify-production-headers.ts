import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { preview } from "vite";

import {
  createSecurityHeaders,
  createStaticHostingHeaders,
} from "../src/lib/security-headers.ts";
import { readWebSecurityOptions } from "../web-security-config.ts";

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const isInlineEventAttribute = (html: string): boolean =>
  /\son[a-z]+\s*=/i.test(html);

const attributeValue = (tag: string, name: string): string | undefined => {
  const match = tag.match(
    new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, "i"),
  );
  return match?.[1];
};

export const findProductionHtmlViolations = (
  html: string,
): ReadonlyArray<string> => {
  const violations: string[] = [];
  for (const tagMatch of html.matchAll(/<(script|style)\b[^>]*>/gi)) {
    const tag = tagMatch[0];
    const name = tagMatch[1].toLowerCase();
    if (name === "style") {
      violations.push(`inline style block: ${tag}`);
      continue;
    }
    const src = attributeValue(tag, "src");
    if (src === undefined || src.trim() === "") {
      violations.push("inline script without src attribute");
      continue;
    }
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(src)) {
      violations.push(`script src is not self-hosted: ${src}`);
    }
  }
  if (isInlineEventAttribute(html)) {
    violations.push("inline event handler attribute");
  }
  if (/\sstyle\s*=/i.test(html)) {
    violations.push("inline style attribute");
  }
  return violations;
};

const productionAssetPaths = (html: string): ReadonlyArray<string> => {
  const paths = new Set<string>();
  for (const tagMatch of html.matchAll(/<(?:script|link)\b[^>]*>/gi)) {
    const tag = tagMatch[0];
    const target = attributeValue(tag, "src") ?? attributeValue(tag, "href");
    if (
      target !== undefined &&
      target.startsWith("/") &&
      !target.startsWith("//")
    ) {
      paths.add(target);
    }
  }
  return [...paths];
};

export const assertProductionHeaders = (
  headers: Headers,
  path: string,
  expectedHeaders: Readonly<Record<string, string>> = createSecurityHeaders(
    "production",
  ),
): void => {
  for (const [name, expected] of Object.entries(expectedHeaders)) {
    assert.equal(
      headers.get(name),
      expected,
      `${path} returned an incorrect or missing ${name} header`,
    );
  }
};

export const verifyProductionHeaders = async (
  outDir: string,
): Promise<ReadonlyArray<string>> => {
  const resolvedOutDir = resolve(outDir);
  const securityOptions = readWebSecurityOptions("production", webRoot);
  const expectedHeaders = createSecurityHeaders("production", securityOptions);
  const hostingHeaders = await readFile(
    join(resolvedOutDir, "_headers"),
    "utf8",
  );
  assert.equal(
    hostingHeaders,
    createStaticHostingHeaders("production", securityOptions),
    "Built _headers artifact does not match the production security headers",
  );
  const indexHtml = await readFile(join(resolvedOutDir, "index.html"), "utf8");
  const violations = findProductionHtmlViolations(indexHtml);
  assert.deepEqual(
    violations,
    [],
    `Built index.html violates the production CSP: ${violations.join("; ")}`,
  );
  const assetPaths = productionAssetPaths(indexHtml);
  assert.ok(
    assetPaths.length > 0,
    "Built index.html references no same-origin assets",
  );

  const server = await preview({
    root: webRoot,
    logLevel: "silent",
    build: { outDir: resolvedOutDir },
    preview: { host: "127.0.0.1", port: 0, strictPort: false },
  });
  try {
    const baseUrl = server.resolvedUrls?.local[0];
    assert.ok(baseUrl, "Vite preview server did not report a local URL");
    const paths = ["/", "/connect", ...assetPaths];
    for (const path of paths) {
      const response: Response = await fetch(new URL(path, baseUrl));
      assert.equal(
        response.status,
        200,
        `${path} returned HTTP ${response.status}`,
      );
      assertProductionHeaders(response.headers, path, expectedHeaders);
      if (path === "/" || path === "/connect") {
        assert.match(
          response.headers.get("content-type") ?? "",
          /^text\/html/,
          `${path} was not served as HTML`,
        );
      }
      await response.arrayBuffer();
    }
    return paths;
  } finally {
    await server.close();
  }
};

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(resolve(entry)).href) {
  const outDir = join(webRoot, "dist");
  const checked = await verifyProductionHeaders(outDir);
  console.log(
    `Verified production security headers on ${checked.length} responses from ${outDir}`,
  );
}
