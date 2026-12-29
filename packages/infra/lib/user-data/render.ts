import { readAsset } from "./assets.ts";
import {
  BOOTSTRAP_ASSET,
  CLOUDFORMATION_SIGNAL_ASSET,
  COMMON_HELPER_ASSET,
  COMMON_HELPERS_PLACEHOLDER,
  FILE_MARKER,
  FILES_PLACEHOLDER,
  SIGNAL_HELPERS_PLACEHOLDER,
  TAILSCALE_BOOTSTRAP_ASSET,
  TAILSCALE_SETUP_SCRIPT_ASSET,
} from "./constants.ts";
import { writeHeredoc } from "./heredoc.ts";
import {
  INSTALLED_FILES,
  isInstalled,
  resolveInstalledAsset,
} from "./manifest.ts";
import {
  assertNoResidualTokens,
  substituteBootstrapTokens,
  substituteTokens,
} from "./template.ts";
import type { InstalledFile, UserDataConfig, UserDataValues } from "./types.ts";

export { renderUserDataStub, type BootstrapAssetLocation } from "./stub.ts";

const renderInstalledFile = (
  file: InstalledFile,
  values: UserDataValues,
  assetsDir: string | undefined,
): string => {
  const asset = resolveInstalledAsset(file, values.tlsMode);
  const content = substituteTokens(readAsset(asset, assetsDir), values);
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
 * Pure bootstrap renderer: requires both bootstrap placeholders, inlines
 * opencode-common.sh, injects heredoc installs from INSTALLED_FILES filtered by
 * exposure mode using the TLS-selected Caddyfile, substitutes public
 * config/deployment tokens, rejects residual tokens, and returns a standalone
 * bash bootstrap. The result is delivered as a CDK S3 asset, not directly in
 * EC2 UserData. No secrets are accepted or embedded.
 */
export const renderBootstrap = (
  values: UserDataValues,
  assetsDir?: string,
): string => {
  const bootstrapAsset =
    values.exposure === "tailscale"
      ? TAILSCALE_BOOTSTRAP_ASSET
      : BOOTSTRAP_ASSET;
  const bootstrapSource = readAsset(bootstrapAsset, assetsDir);
  if (!bootstrapSource.includes(FILES_PLACEHOLDER)) {
    throw new Error(`${bootstrapAsset} is missing the file placeholder`);
  }
  if (!bootstrapSource.includes(COMMON_HELPERS_PLACEHOLDER)) {
    throw new Error(
      `${bootstrapAsset} is missing the common helpers placeholder`,
    );
  }
  if (!bootstrapSource.includes(SIGNAL_HELPERS_PLACEHOLDER)) {
    throw new Error(
      `${bootstrapAsset} is missing the signal helpers placeholder`,
    );
  }
  const commonHelpers = readAsset(COMMON_HELPER_ASSET, assetsDir);
  const signalHelpers = readAsset(CLOUDFORMATION_SIGNAL_ASSET, assetsDir);
  const files = INSTALLED_FILES.filter((file) =>
    isInstalled(file, values.exposure),
  )
    .map((file) => renderInstalledFile(file, values, assetsDir))
    .join("\n");
  const rendered = substituteBootstrapTokens(
    bootstrapSource
      .replace(COMMON_HELPERS_PLACEHOLDER, () => commonHelpers)
      .replace(SIGNAL_HELPERS_PLACEHOLDER, () => signalHelpers)
      .replace(FILES_PLACEHOLDER, () => files),
    values,
  );
  assertNoResidualTokens(rendered);
  return rendered;
};

/**
 * Renders the full Tailscale setup script installed by the rendered bootstrap
 * asset. Also used by the offline
 * `pnpm --filter @opencode-bazook/infra run render:tailscale-setup` command.
 */
export const renderTailscaleSetupScript = (
  values: UserDataConfig,
  assetsDir?: string,
): string => {
  const rendered = substituteTokens(
    readAsset(TAILSCALE_SETUP_SCRIPT_ASSET, assetsDir),
    values,
  );
  assertNoResidualTokens(rendered);
  return rendered;
};
