import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Default package assets location resolved relative to this module, never cwd. */
export const DEFAULT_ASSETS_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "assets",
);

/** Reads a static asset from the given assets directory (defaults to package assets). */
export const readAsset = (
  asset: string,
  assetsDir: string = DEFAULT_ASSETS_DIR,
): string => readFileSync(join(assetsDir, asset), "utf8");
