import { readAsset } from "./assets.ts";
import {
  BOOTSTRAP_ASSET,
  BOOTSTRAP_MARKER,
  BOOTSTRAP_PATH,
  COMMON_HELPER_ASSET,
  COMMON_HELPERS_PLACEHOLDER,
  FILE_MARKER,
  FILES_PLACEHOLDER,
  TAILSCALE_BOOTSTRAP_ASSET,
  TAILSCALE_SETUP_SCRIPT_ASSET,
} from "./constants.ts";
import { writeHeredoc } from "./heredoc.ts";
import {
  INSTALLED_FILES,
  isInstalled,
  resolveInstalledAsset,
} from "./manifest.ts";
import { assertNoResidualTokens, substituteTokens } from "./template.ts";
import type { InstalledFile, UserDataValues } from "./types.ts";

const renderInstalledFile = (
  file: InstalledFile,
  values: UserDataValues,
): string => {
  const asset = resolveInstalledAsset(file, values.tlsMode);
  const content = substituteTokens(readAsset(asset), values);
  return writeHeredoc({
    target: file.target,
    marker: FILE_MARKER,
    content,
    mode: file.mode,
    markerError: `${asset} contains the heredoc marker`,
    createParentDirectory: true,
  });
};

/**
 * Lightsail prepends its own #!/bin/sh script to user data, so our shebang
 * becomes a comment and dash would parse bash syntax. This wrapper stays POSIX,
 * writes the bash bootstrap to BOOTSTRAP_PATH (0700), and execs /bin/bash.
 */
const wrapForLightsail = (bashScript: string): string =>
  writeHeredoc({
    target: BOOTSTRAP_PATH,
    marker: BOOTSTRAP_MARKER,
    content: bashScript,
    mode: "0700",
    markerError: "bootstrap.sh contains the wrapper heredoc marker",
    leadingLines: ["#!/bin/sh"],
    trailingLines: [`exec /bin/bash ${BOOTSTRAP_PATH}`],
  });

/**
 * Pure renderer: requires both bootstrap placeholders, inlines opencode-common.sh,
 * injects heredoc installs from INSTALLED_FILES filtered by exposure mode using
 * the TLS-selected Caddyfile, substitutes public config/deployment tokens,
 * rejects residual tokens, then wraps the bash bootstrap for Lightsail's
 * prepended sh prefix. No secrets are accepted or embedded.
 */
export const renderUserData = (values: UserDataValues): string => {
  const bootstrapAsset =
    values.exposure === "tailscale"
      ? TAILSCALE_BOOTSTRAP_ASSET
      : BOOTSTRAP_ASSET;
  const bootstrapSource = readAsset(bootstrapAsset);
  if (!bootstrapSource.includes(FILES_PLACEHOLDER)) {
    throw new Error(`${bootstrapAsset} is missing the file placeholder`);
  }
  if (!bootstrapSource.includes(COMMON_HELPERS_PLACEHOLDER)) {
    throw new Error(
      `${bootstrapAsset} is missing the common helpers placeholder`,
    );
  }
  const commonHelpers = readAsset(COMMON_HELPER_ASSET);
  const files = INSTALLED_FILES.filter((file) =>
    isInstalled(file, values.exposure),
  )
    .map((file) => renderInstalledFile(file, values))
    .join("\n");
  const rendered = substituteTokens(
    bootstrapSource
      .replace(COMMON_HELPERS_PLACEHOLDER, () => commonHelpers)
      .replace(FILES_PLACEHOLDER, () => files),
    values,
  );
  assertNoResidualTokens(rendered);
  return wrapForLightsail(rendered);
};

/**
 * Renders the full Tailscale setup script installed only in the private bucket.
 * The instance loader downloads it, verifies its SHA-256, and executes it.
 */
export const renderTailscaleSetupScript = (values: UserDataValues): string => {
  const rendered = substituteTokens(
    readAsset(TAILSCALE_SETUP_SCRIPT_ASSET),
    values,
  );
  assertNoResidualTokens(rendered);
  return rendered;
};
