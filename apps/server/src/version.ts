import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Read the version from the nearest package.json. Source, bundled chunks, and
 * the installed bin all live at different depths, so walk up to the manifest.
 */
const readPackageVersion = (): string => {
  let directory = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    try {
      const manifest: unknown = JSON.parse(
        readFileSync(join(directory, "package.json"), "utf8"),
      );
      if (isRecord(manifest) && typeof manifest.version === "string") {
        return manifest.version;
      }
    } catch {
      // Keep walking up until the package manifest is found.
    }
    const parent = dirname(directory);
    if (parent === directory) {
      throw new Error("Unable to locate package.json for connector version");
    }
    directory = parent;
  }
};

export const ConnectorVersion = readPackageVersion();
