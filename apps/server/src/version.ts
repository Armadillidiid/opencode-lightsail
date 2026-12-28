import packageJson from "../package.json" with { type: "json" };

declare const __CONNECTOR_VERSION__: string | undefined;

/**
 * Build-time value injected by Vite from package.json; source runs and tests
 * fall back to the package manifest so the version has one source.
 */
export const ConnectorVersion: string =
  typeof __CONNECTOR_VERSION__ === "string"
    ? __CONNECTOR_VERSION__
    : packageJson.version;
