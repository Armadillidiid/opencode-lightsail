/**
 * Single substitution table for user-data tokens. Token syntax is __NAME__ where
 * NAME matches [A-Z_]+; values come from validated config or DEPLOYMENT
 * constants. Assets must use tokens instead of hardcoded deployment literals.
 */
import { createHash } from "node:crypto";
import { DEPLOYMENT } from "../deployment/constants.ts";
import { readAsset } from "./assets.ts";
import { TAILSCALE_SETUP_SCRIPT_ASSET } from "./constants.ts";
import type { TokenDefinition, UserDataValues } from "./types.ts";

const TOKEN_DELIMITER = "__";
const TOKEN_NAME_PATTERN = "[A-Z_]+";

const tokenPattern = (): RegExp =>
  new RegExp(`${TOKEN_DELIMITER}${TOKEN_NAME_PATTERN}${TOKEN_DELIMITER}`, "g");

const placeholder = (name: string): string =>
  `${TOKEN_DELIMITER}${name}${TOKEN_DELIMITER}`;

const constant = (value: string | number) => () => String(value);

const requireTailscale = (values: UserDataValues) => {
  if (values.tailscale === undefined) {
    throw new Error("Tailscale user-data token requires tailscale config");
  }
  return values.tailscale;
};

const tailscaleSetupScriptSha256 = (values: UserDataValues): string => {
  const rendered = substituteTokens(
    readAsset(TAILSCALE_SETUP_SCRIPT_ASSET),
    values,
  );
  assertNoResidualTokens(rendered);
  return createHash("sha256").update(rendered, "utf8").digest("hex");
};

const TOKEN_DEFINITIONS = [
  { name: "HOSTNAME", resolve: (values) => values.hostname },
  { name: "BUCKET", resolve: (values) => values.bucketName },
  { name: "REGION", resolve: (values) => values.region },
  { name: "OPENCODE_VERSION", resolve: (values) => values.opencodeVersion },
  {
    name: "BACKUP_RETENTION_DAYS",
    resolve: (values) => String(values.backupRetentionDays),
  },
  { name: "TLS_MODE", resolve: (values) => values.tlsMode },
  {
    name: "TAILSCALE_HOSTNAME",
    resolve: (values) => requireTailscale(values).hostname,
  },
  {
    name: "TAILSCALE_ACCESS",
    resolve: (values) => requireTailscale(values).access,
  },
  {
    name: "TAILSCALE_HTTPS_PORT",
    resolve: (values) => String(requireTailscale(values).httpsPort),
  },
  {
    name: "TAILSCALE_AUTH_KEY_OBJECT",
    resolve: (values) => requireTailscale(values).authKeyObject,
  },
  {
    name: "TAILSCALE_SETUP_SCRIPT_OBJECT",
    resolve: (values) => requireTailscale(values).setupScriptObject,
  },
  {
    name: "TAILSCALE_SETUP_SCRIPT_SHA256",
    resolve: tailscaleSetupScriptSha256,
  },
  {
    name: "TAILSCALE_SETUP_SCRIPT",
    resolve: constant(DEPLOYMENT.tailscaleSetupScriptPath),
  },
  {
    name: "TAILSCALE_SERVE_STATE_PATH",
    resolve: constant(DEPLOYMENT.tailscaleServeStatePath),
  },
  {
    name: "TAILSCALE_LOCK_PATH",
    resolve: constant(DEPLOYMENT.tailscaleLockPath),
  },
  { name: "OPENCODE_PORT", resolve: constant(DEPLOYMENT.port) },
  { name: "OPENCODE_USER", resolve: constant(DEPLOYMENT.user) },
  { name: "OPENCODE_HOME", resolve: constant(DEPLOYMENT.home) },
  { name: "OPENCODE_WORKSPACE", resolve: constant(DEPLOYMENT.workspace) },
  { name: "OPENCODE_BASE_DIR", resolve: constant(DEPLOYMENT.baseDir) },
  { name: "OPENCODE_BIN_DIR", resolve: constant(DEPLOYMENT.binDir) },
  { name: "OPENCODE_BACKUP_DIR", resolve: constant(DEPLOYMENT.backupDir) },
  { name: "OPENCODE_SECRETS_PATH", resolve: constant(DEPLOYMENT.secretsPath) },
  {
    name: "OPENCODE_COMMON_SCRIPT",
    resolve: constant(DEPLOYMENT.commonScriptPath),
  },
  { name: "CADDYFILE_PATH", resolve: constant(DEPLOYMENT.caddyfilePath) },
  {
    name: "OPENCODE_BOOTSTRAP_LOG",
    resolve: constant(DEPLOYMENT.bootstrapLogPath),
  },
  { name: "OPENCODE_BACKUP_LOG", resolve: constant(DEPLOYMENT.backupLogPath) },
  { name: "OPENCODE_BIN", resolve: constant(DEPLOYMENT.opencodeBin) },
  {
    name: "OPENCODE_INSTALL_BIN_DIR",
    resolve: constant(DEPLOYMENT.opencodeInstallBinDir),
  },
  {
    name: "OPENCODE_XDG_CONFIG_HOME",
    resolve: constant(DEPLOYMENT.xdgConfigHome),
  },
  {
    name: "OPENCODE_XDG_STATE_HOME",
    resolve: constant(DEPLOYMENT.xdgStateHome),
  },
  { name: "OPENCODE_XDG_DATA_HOME", resolve: constant(DEPLOYMENT.xdgDataHome) },
  {
    name: "OPENCODE_XDG_CACHE_HOME",
    resolve: constant(DEPLOYMENT.xdgCacheHome),
  },
  { name: "OPENCODE_CONFIG_DIR", resolve: constant(DEPLOYMENT.configDir) },
  { name: "OPENCODE_DB_PATH", resolve: constant(DEPLOYMENT.dbPath) },
] as const satisfies readonly TokenDefinition[];

/** Replaces every known __NAME__ token in text with its resolved value; absent tokens are not resolved. */
export const substituteTokens = (
  text: string,
  values: UserDataValues,
): string =>
  TOKEN_DEFINITIONS.reduce((result, definition) => {
    const token = placeholder(definition.name);
    return result.includes(token)
      ? result.replaceAll(token, definition.resolve(values))
      : result;
  }, text);

/**
 * Fails if any __NAME__ token remains after substitution (including token-like
 * text introduced by a configured value), catching unresolved placeholders
 * before rendering completes.
 */
export const assertNoResidualTokens = (text: string): void => {
  const leftover = text.match(tokenPattern());
  if (leftover) {
    throw new Error(
      `Unreplaced user-data tokens: ${[...new Set(leftover)].join(", ")}`,
    );
  }
};
