import { readAsset } from "./assets.ts";
import {
  BOOTSTRAP_ASSET,
  BOOTSTRAP_PATH,
  CLOUDFORMATION_SIGNAL_ASSET,
  COMMON_HELPER_ASSET,
  COMMON_HELPERS_PLACEHOLDER,
  FILE_MARKER,
  FILES_PLACEHOLDER,
  MAX_USER_DATA_ENCODED_BYTES,
  MAX_USER_DATA_RAW_BYTES,
  SIGNAL_HELPERS_PLACEHOLDER,
  TAILSCALE_BOOTSTRAP_ASSET,
  TAILSCALE_SETUP_SCRIPT_ASSET,
  USER_DATA_LOG_PATH,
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

/** Coordinates of the rendered bootstrap stored as a CDK S3 asset. */
export interface BootstrapAssetLocation {
  readonly bucket: string;
  readonly key: string;
  readonly sha256?: string;
}

const fillLiteral = (template: string, token: string, value: string): string =>
  template.replaceAll(token, () => value);

const USER_DATA_STUB_TEMPLATE = `#!/bin/bash
set -euo pipefail
exec > >(tee -a __USER_DATA_LOG__) 2>&1
echo "[user-data] start $(date -u +%FT%TZ) host=__HOSTNAME__"
export DEBIAN_FRONTEND=noninteractive
ensure_ssm_agent() {
  if systemctl is-active --quiet amazon-ssm-agent.service 2>/dev/null; then
    return 0
  fi
  if ! command -v amazon-ssm-agent >/dev/null 2>&1; then
    apt-get update -y || true
    if ! apt-get install -y amazon-ssm-agent; then
      if command -v snap >/dev/null 2>&1; then
        snap install amazon-ssm-agent --classic || true
      fi
    fi
  fi
  systemctl enable --now amazon-ssm-agent.service >/dev/null 2>&1 || true
}
ensure_ssm_agent
echo "[user-data] ensuring AWS CLI v2 for bootstrap asset download"
aws_cli_major_version() {
  aws --version 2>&1 | sed -n 's/^aws-cli\\/\\([0-9][0-9]*\\)\\..*/\\1/p' | head -n1
}
if ! command -v aws >/dev/null 2>&1 || [ "$(aws_cli_major_version)" != "2" ]; then
  apt-get update -y
  apt-get install -y ca-certificates curl unzip
  awscli_tmp="$(mktemp -d)"
  trap 'rm -rf "\${awscli_tmp}"' EXIT
  curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-$(uname -m).zip" -o "\${awscli_tmp}/awscliv2.zip"
  unzip -q "\${awscli_tmp}/awscliv2.zip" -d "\${awscli_tmp}"
  "\${awscli_tmp}/aws/install" --update
  rm -rf "\${awscli_tmp}"
  trap - EXIT
fi
if [ "$(aws_cli_major_version)" != "2" ]; then
  echo "[user-data] ERROR: AWS CLI v2 installation failed" >&2
  exit 1
fi
# __CLOUDFORMATION_SIGNAL_HELPERS__
signal_user_data_failure() { bootstrap_signal_resource FAILURE || true; }
BOOTSTRAP_PATH="__BOOTSTRAP_PATH__"
BOOTSTRAP_SHA256="__ASSET_SHA256__"
BOOTSTRAP_URI="s3://__ASSET_BUCKET__/__ASSET_KEY__"
install -d -m 0755 "$(dirname "\${BOOTSTRAP_PATH}")"
echo "[user-data] downloading bootstrap asset \${BOOTSTRAP_URI}"
if ! aws s3 cp "\${BOOTSTRAP_URI}" "\${BOOTSTRAP_PATH}" --region "__REGION__" --only-show-errors; then
  echo "[user-data] ERROR: failed to download bootstrap asset \${BOOTSTRAP_URI}; check the instance role S3 read policy and asset bucket" >&2
  signal_user_data_failure
  exit 1
fi
if [ -n "\${BOOTSTRAP_SHA256}" ]; then
  actual_sha256="$(sha256sum "\${BOOTSTRAP_PATH}" | awk '{print $1}')"
  if [ "\${actual_sha256}" != "\${BOOTSTRAP_SHA256}" ]; then
    echo "[user-data] ERROR: bootstrap asset checksum mismatch: got \${actual_sha256}, expected \${BOOTSTRAP_SHA256}" >&2
    signal_user_data_failure
    exit 1
  fi
fi
chmod 0700 "\${BOOTSTRAP_PATH}"
echo "[user-data] executing bootstrap asset"
exec /bin/bash "\${BOOTSTRAP_PATH}"
`;

/**
 * Renders the tiny EC2 UserData stub that ensures SSM agent and AWS CLI v2
 * availability, downloads the rendered bootstrap CDK asset using the instance
 * role, verifies its SHA-256 when provided, and executes it. Contains only
 * public asset coordinates and config; no secrets.
 */
export const renderUserDataStub = (
  values: UserDataValues,
  asset: BootstrapAssetLocation,
): string => {
  const replacements: ReadonlyArray<readonly [string, string]> = [
    ["__USER_DATA_LOG__", USER_DATA_LOG_PATH],
    ["__HOSTNAME__", values.hostname],
    ["__STACK_NAME__", values.stackName],
    ["__REGION__", values.region],
    ["__BOOTSTRAP_PATH__", BOOTSTRAP_PATH],
    ["__ASSET_SHA256__", asset.sha256 ?? ""],
    ["__ASSET_BUCKET__", asset.bucket],
    ["__ASSET_KEY__", asset.key],
  ];
  const template = USER_DATA_STUB_TEMPLATE.replace(
    SIGNAL_HELPERS_PLACEHOLDER,
    () => readAsset(CLOUDFORMATION_SIGNAL_ASSET),
  );
  const stub = replacements.reduce(
    (result, [token, value]) => fillLiteral(result, token, value),
    template,
  );
  assertNoResidualTokens(stub);
  const rawBytes = Buffer.byteLength(stub, "utf8");
  const encodedBytes = Buffer.byteLength(
    Buffer.from(stub, "utf8").toString("base64"),
    "utf8",
  );
  if (
    rawBytes > MAX_USER_DATA_RAW_BYTES ||
    encodedBytes > MAX_USER_DATA_ENCODED_BYTES
  ) {
    throw new Error(
      `User-data stub exceeds EC2 budget: ${rawBytes} raw bytes (limit ${MAX_USER_DATA_RAW_BYTES}) and ${encodedBytes} base64 bytes (limit ${MAX_USER_DATA_ENCODED_BYTES})`,
    );
  }
  return stub;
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
