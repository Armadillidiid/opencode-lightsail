import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { renderBootstrap } from "../lib/user-data/render.ts";
import {
  renderUserDataStub,
  type BootstrapAssetLocation,
} from "../lib/user-data/stub.ts";
import { MAX_USER_DATA_RAW_BYTES } from "../lib/user-data/constants.ts";
import type { UserDataValues } from "../lib/user-data/types.ts";

export const TEST_DEPLOYMENT_ID = "123e4567-e89b-12d3-a456-426614174000";
export const testStackName = (deploymentId: string): string =>
  `OpenCodeBazook-${deploymentId}`;
export const testBucketName = (deploymentId: string): string =>
  `opencode-bazook-${deploymentId}`;
export const testSecretsParameterName = (deploymentId: string): string =>
  `/opencode-bazook/${deploymentId}/secrets.env`;
export const testTailscaleAuthKeyParameterName = (
  deploymentId: string,
): string => `/opencode-bazook/${deploymentId}/tailscale-auth-key`;
export const testKeyPairName = (deploymentId: string): string =>
  `opencode-bazook-${deploymentId}-key`;

export const TEST_STACK_NAME = testStackName(TEST_DEPLOYMENT_ID);
export const TEST_BUCKET_NAME = testBucketName(TEST_DEPLOYMENT_ID);
export const TEST_SECRETS_PARAMETER_NAME =
  testSecretsParameterName(TEST_DEPLOYMENT_ID);
export const TEST_TAILSCALE_AUTH_KEY_PARAMETER_NAME =
  testTailscaleAuthKeyParameterName(TEST_DEPLOYMENT_ID);
export const TEST_KEY_PAIR_NAME = testKeyPairName(TEST_DEPLOYMENT_ID);

export const USER_DATA_FIXTURE: UserDataValues = {
  stackName: TEST_STACK_NAME,
  hostname: "test.example.com",
  bucketName: TEST_BUCKET_NAME,
  secretsParameterName: TEST_SECRETS_PARAMETER_NAME,
  region: "eu-west-2",
  opencodeVersion: "2.6.4",
  backupRetentionDays: 30,
  tlsMode: "auto",
  exposure: "caddy",
  tailscale: undefined,
};

export const TAILSCALE_FIXTURE: UserDataValues = {
  ...USER_DATA_FIXTURE,
  exposure: "tailscale",
  tailscale: {
    hostname: "box.tail1234.ts.net",
    access: "serve",
    httpsPort: 443,
    authKeyParameterName: TEST_TAILSCALE_AUTH_KEY_PARAMETER_NAME,
  },
};

export const STUB_ASSET_FIXTURE: BootstrapAssetLocation = {
  bucket: "cdk-assets-bucket",
  key: "bootstrap-asset-hash.sh",
  sha256: "a".repeat(64),
};

/** Raw UserData budget enforced by the stub renderer. */
export const USER_DATA_BUDGET_BYTES = MAX_USER_DATA_RAW_BYTES;
/** Outer base64-encoded EC2 UserData limit. */
export const USER_DATA_ENCODED_BUDGET_BYTES = 16 * 1024;

/** Measures raw UTF-8 and CloudFormation outer base64 UserData sizes. */
export const userDataSizes = (
  raw: string,
): { rawBytes: number; base64Bytes: number } => ({
  rawBytes: Buffer.byteLength(raw, "utf8"),
  base64Bytes: Buffer.byteLength(
    Buffer.from(raw, "utf8").toString("base64"),
    "utf8",
  ),
});

export const renderFixture = (
  overrides: Partial<UserDataValues> = {},
): string => renderBootstrap({ ...USER_DATA_FIXTURE, ...overrides });

export const renderStubFixture = (
  overrides: Partial<UserDataValues> = {},
  asset: Partial<BootstrapAssetLocation> = {},
): string =>
  renderUserDataStub(
    { ...USER_DATA_FIXTURE, ...overrides },
    { ...STUB_ASSET_FIXTURE, ...asset },
  );

export const renderTailscaleFixture = (
  overrides: Partial<UserDataValues> = {},
): string => renderBootstrap({ ...TAILSCALE_FIXTURE, ...overrides });

export const readAsset = (name: string): string =>
  readFileSync(
    fileURLToPath(new URL(`../assets/${name}`, import.meta.url)),
    "utf8",
  );

export const assertShellSyntax = (
  shell: "sh" | "bash",
  script: string,
): void => {
  const result = spawnSync(shell, ["-n"], { input: script, encoding: "utf8" });
  if (result.error) throw result.error;
  expect({ status: result.status, stderr: result.stderr }).toEqual({
    status: 0,
    stderr: "",
  });
};

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const extractInstalledFile = (
  script: string,
  target: string,
): string => {
  const header = script.match(
    new RegExp(`^cat > ${escapeRegExp(target)} <<'([^']+)'$`, "m"),
  );
  expect(header).not.toBeNull();
  if (!header) throw new Error(`Installed file header not found for ${target}`);
  const marker = header[1];
  const bodyStart = header.index! + header[0].length + 1;
  const endMarker = `\n${marker}\n`;
  const end = script.indexOf(endMarker, bodyStart);
  expect(end).toBeGreaterThan(bodyStart);
  return script.slice(bodyStart, end);
};

export const extractBootstrap = (script: string): string => script;

export const decodeUserData = (raw: unknown): string => {
  if (typeof raw === "string") return raw;
  if (typeof raw === "object" && raw !== null && "Fn::Base64" in raw) {
    const encoded = raw["Fn::Base64"];
    if (typeof encoded === "string") return encoded;
  }
  return JSON.stringify(raw);
};
