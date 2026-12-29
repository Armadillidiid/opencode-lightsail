import packageJson from "../package.json" with { type: "json" };

/**
 * Single source of the deployment stack version, read from the infra package
 * manifest and applied as the `<project>-version` resource tag.
 */
export const BAZOOK_VERSION: string = packageJson.version;
