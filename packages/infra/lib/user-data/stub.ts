import { readAsset } from "./assets.ts";
import {
  BOOTSTRAP_PATH,
  CLOUDFORMATION_SIGNAL_ASSET,
  MAX_USER_DATA_ENCODED_BYTES,
  MAX_USER_DATA_RAW_BYTES,
  SIGNAL_HELPERS_PLACEHOLDER,
  USER_DATA_LOG_PATH,
  USER_DATA_STUB_ASSET,
} from "./constants.ts";
import { assertNoResidualTokens } from "./template.ts";
import type { UserDataValues } from "./types.ts";

/** Coordinates of the rendered bootstrap stored as a CDK S3 asset. */
export interface BootstrapAssetLocation {
  readonly bucket: string;
  readonly key: string;
  readonly sha256?: string;
}

const fillLiteral = (template: string, token: string, value: string): string =>
  template.replaceAll(token, () => value);

/**
 * Renders the tiny EC2 UserData stub that ensures SSM agent and AWS CLI v2
 * availability, downloads the rendered bootstrap CDK asset using the instance
 * role, verifies its SHA-256 when provided, and executes it. Contains only
 * public asset coordinates and config; no secrets.
 */
export const renderUserDataStub = (
  values: UserDataValues,
  asset: BootstrapAssetLocation,
  assetsDir?: string,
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
  const template = readAsset(USER_DATA_STUB_ASSET, assetsDir).replace(
    SIGNAL_HELPERS_PLACEHOLDER,
    () => readAsset(CLOUDFORMATION_SIGNAL_ASSET, assetsDir),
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
