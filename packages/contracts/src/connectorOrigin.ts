import { Result } from "effect";

/** Loopback address the Local connector binds to. Never bind to a non-loopback interface. */
export const ConnectorHost = "127.0.0.1";

/** Default hosted frontend origin for local development when CONNECTOR_WEB_ORIGIN is unset. */
export const DefaultWebOrigin = "http://localhost:3000";

/** Environment variable naming explicit local development web origins. */
export const ConnectorDevOriginsEnvName = "CONNECTOR_DEV_ORIGINS";

/**
 * Default local development web origins used when CONNECTOR_WEB_ORIGIN is
 * unset. These are fixed defaults, not inferred from arbitrary localhost ports.
 */
export const DefaultDevWebOrigins: ReadonlyArray<string> = [
  DefaultWebOrigin,
  "http://127.0.0.1:3000",
];

/**
 * Validate and normalize an exact absolute http(s) origin.
 * Rejects credentials, paths, query strings, fragments, whitespace, and
 * wildcards.
 */
export const normalizeOrigin = (value: string): string | undefined => {
  if (value.length === 0 || value !== value.trim() || value.includes("*")) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return undefined;
  }
  if (url.username !== "" || url.password !== "") {
    return undefined;
  }
  if (url.search !== "" || url.hash !== "") {
    return undefined;
  }
  if (url.pathname !== "/") {
    return undefined;
  }
  if (url.origin.includes("*")) {
    return undefined;
  }
  return url.origin;
};

/**
 * Parse a comma-separated list of exact origins. An empty string explicitly
 * represents an empty allowlist; blank entries in a non-empty list are invalid.
 */
export const parseOriginList = (
  value: string,
): Result.Result<ReadonlyArray<string>, string> => {
  if (value === "") {
    return Result.succeed([]);
  }
  const origins: Array<string> = [];
  for (const entry of value.split(",")) {
    const trimmed = entry.trim();
    const origin = normalizeOrigin(trimmed);
    if (origin === undefined) {
      return Result.fail(trimmed.length === 0 ? "empty origin entry" : trimmed);
    }
    origins.push(origin);
  }
  return Result.succeed([...new Set(origins)]);
};

/** Loopback HTTP origin for the Local connector, without a port. */
export const ConnectorOrigin = `http://${ConnectorHost}`;

/** CSP connect-src source for the loopback Local connector. */
export const LoopbackConnectorConnectSource = `${ConnectorOrigin}:*`;
