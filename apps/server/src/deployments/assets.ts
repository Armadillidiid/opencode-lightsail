import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const INFRA_ASSET_SENTINEL = "bootstrap.sh";

/**
 * Resolve the infrastructure assets directory for either the source layout
 * (packages/infra/assets) or the packaged connector layout (dist/infra/assets).
 */
export const resolveInfraAssetsDir = (
  moduleUrl: string = import.meta.url,
): string => {
  const moduleDir = dirname(fileURLToPath(moduleUrl));
  const candidates = [
    resolve(moduleDir, "../infra/assets"),
    resolve(moduleDir, "infra/assets"),
    resolve(moduleDir, "../../../../packages/infra/assets"),
  ];
  for (const candidate of candidates) {
    if (existsSync(resolve(candidate, INFRA_ASSET_SENTINEL))) {
      return candidate;
    }
  }
  throw new Error(
    "Unable to locate infrastructure assets directory; expected " +
      INFRA_ASSET_SENTINEL +
      " in one of: " +
      candidates.join(", "),
  );
};
