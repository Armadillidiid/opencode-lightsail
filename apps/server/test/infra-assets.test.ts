import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  INFRA_ASSET_SENTINEL,
  resolveInfraAssetsDir,
} from "../src/deployments/assets.ts";

describe("infra asset resolution", () => {
  it("resolves the source workspace assets directory", () => {
    const dir = resolveInfraAssetsDir();
    expect(dir).toContain("packages/infra/assets");
    expect(resolveInfraAssetsDir()).toBe(dir);
  });

  it("resolves packaged assets from dist/chunks and dist root module layouts", () => {
    const root = mkdtempSync(join(tmpdir(), "connector-infra-assets-"));
    try {
      const assets = join(root, "dist", "infra", "assets");
      mkdirSync(assets, { recursive: true });
      mkdirSync(join(root, "dist", "chunks"), { recursive: true });
      writeFileSync(join(assets, INFRA_ASSET_SENTINEL), "#!/bin/sh\n");

      const fromChunk = resolveInfraAssetsDir(
        pathToFileURL(join(root, "dist", "chunks", "cdk-toolkit-abc.mjs")).href,
      );
      expect(fromChunk).toBe(assets);

      const fromRoot = resolveInfraAssetsDir(
        pathToFileURL(join(root, "dist", "cli.mjs")).href,
      );
      expect(fromRoot).toBe(assets);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("throws a clear error when packaged assets are missing", () => {
    const root = mkdtempSync(join(tmpdir(), "connector-infra-assets-missing-"));
    try {
      mkdirSync(join(root, "dist"), { recursive: true });
      expect(() =>
        resolveInfraAssetsDir(
          pathToFileURL(join(root, "dist", "cli.mjs")).href,
        ),
      ).toThrow(/infrastructure assets directory/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
