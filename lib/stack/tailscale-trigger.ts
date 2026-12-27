import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duration, Stack } from "aws-cdk-lib";
import { PolicyStatement } from "aws-cdk-lib/aws-iam";
import { Code, Runtime } from "aws-cdk-lib/aws-lambda";
import type { CfnBucket } from "aws-cdk-lib/aws-lightsail";
import { TriggerFunction } from "aws-cdk-lib/triggers";
import type { Construct } from "constructs";
import type { TailscaleSetupUploadConfig } from "../../assets/tailscale-setup-upload-handler.ts";
import type { ResolvedConfig } from "../config/types.ts";
import { readAsset } from "../user-data/assets.ts";
import {
  renderTailscaleSetupScript,
  renderUserData,
} from "../user-data/render.ts";

export type { TailscaleSetupUploadConfig };

export const TAILSCALE_UPLOAD_HANDLER_ASSET =
  "tailscale-setup-upload-handler.ts";
export const TAILSCALE_UPLOAD_WRAPPER_ASSET =
  "tailscale-setup-upload-wrapper.mjs";

const sha256 = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex");

const requireTailscale = (config: ResolvedConfig) => {
  if (config.exposure !== "tailscale" || config.tailscale === undefined) {
    throw new Error(
      "Tailscale setup script upload trigger requires exposure=tailscale",
    );
  }
  return config.tailscale;
};

/**
 * Builds the public handler configuration. The trigger input hash covers the
 * rendered setup script, the rendered instance user data (assets and expected
 * script hash), and all resolved config (including the public auth-key
 * parameter name) so any setup-script, parameter-name, or
 * Instance-replacement-relevant change produces a new handler asset/version
 * and re-executes the trigger. The parameter value is never read at synthesis
 * time and changing only its value does not change this fingerprint.
 */
export const buildTailscaleSetupUploadConfig = (
  config: ResolvedConfig,
): TailscaleSetupUploadConfig => {
  const tailscale = requireTailscale(config);
  const setupScript = renderTailscaleSetupScript(config);
  const userData = renderUserData(config);
  return {
    bucketName: config.bucketName,
    authKeyObject: tailscale.authKeyObject,
    authKeyParameterName: tailscale.authKeyParameterName,
    objectKey: tailscale.setupScriptObject,
    region: config.region,
    setupScript,
    setupScriptSha256: sha256(setupScript),
    triggerInputSha256: sha256(
      JSON.stringify({ config, setupScript, userData }),
    ),
  };
};

/**
 * Writes the real Lambda asset directory: the checked-in TypeScript handler
 * source stripped at synthesis time to plain ESM handler.mjs, the checked-in
 * ESM index.mjs entry wrapper, and the generated public config.json. The
 * package contains no .ts files, so Node.js runs it without type stripping.
 * index.mjs reads sibling config.json, resolves the AWS SDK v3 modules from
 * the runtime NODE_PATH via createRequire, imports ./handler.mjs, and exports
 * index.handler. The handler creates an ephemeral Lightsail bucket access key
 * for uploads and deletes it in a finally block because Lightsail buckets do
 * not support IAM-role or bucket-policy writes.
 */
export const writeTailscaleSetupUploadPackage = (
  directory: string,
  uploadConfig: TailscaleSetupUploadConfig,
): void => {
  mkdirSync(directory, { recursive: true });
  const handlerSource = readAsset(TAILSCALE_UPLOAD_HANDLER_ASSET);
  writeFileSync(
    join(directory, "handler.mjs"),
    stripTypeScriptTypes(handlerSource, {
      mode: "strip",
      sourceUrl: "handler.mjs",
    }),
  );
  writeFileSync(
    join(directory, "index.mjs"),
    readAsset(TAILSCALE_UPLOAD_WRAPPER_ASSET),
  );
  writeFileSync(
    join(directory, "config.json"),
    `${JSON.stringify(uploadConfig, null, 2)}\n`,
  );
};

const parameterArn = (
  partition: string,
  region: string,
  account: string,
  parameterName: string,
): string =>
  `arn:${partition}:ssm:${region}:${account}:parameter${
    parameterName.startsWith("/") ? parameterName : `/${parameterName}`
  }`;

/**
 * Tailscale-only deployment trigger: reads the operator-managed SecureString
 * auth-key parameter with decryption, creates an ephemeral Lightsail bucket
 * access key, uploads the auth key object first and the exact rendered setup
 * script second, and always deletes the ephemeral key, after the private
 * Backup bucket exists. Lightsail buckets do not support IAM-role or
 * bucket-policy object writes, so the function role instead has only
 * GetParameter on the configured parameter and Create/DeleteBucketAccessKey
 * on the exact bucket ARN (resolved by CloudFormation GetAtt Arn because
 * Lightsail bucket ARNs end in a bucket UUID, not the bucket name). S3 uploads
 * use bounded exponential backoff retry for freshly created Lightsail bucket
 * access key propagation, so the Lambda and trigger invocation timeout are
 * 120 seconds to cover the ~42-second retry budget plus cleanup. The default
 * AWS-managed aws/ssm key handles SecureString decryption for IAM principals in
 * the account, so no kms:Decrypt statement or customer-managed KMS key
 * resource is needed. Handler failure fails the stack deployment through the
 * CDK trigger custom resource.
 */
export const createTailscaleSetupUploadTrigger = (
  scope: Construct,
  config: ResolvedConfig,
  bucket: CfnBucket,
): TriggerFunction => {
  const uploadConfig = buildTailscaleSetupUploadConfig(config);
  const stack = Stack.of(scope);
  const assetDirectory = mkdtempSync(
    join(tmpdir(), "opencode-lightsail-tailscale-trigger-"),
  );
  try {
    writeTailscaleSetupUploadPackage(assetDirectory, uploadConfig);
    const handler = new TriggerFunction(scope, "TailscaleSetupUpload", {
      runtime: Runtime.NODEJS_26_X,
      handler: "index.handler",
      code: Code.fromAsset(assetDirectory),
      timeout: Duration.seconds(120),
      description:
        "Uploads the Tailscale auth key and rendered Tailscale setup script to the private Backup bucket during deployment",
    });
    handler.addToRolePolicy(
      new PolicyStatement({
        actions: [
          "lightsail:CreateBucketAccessKey",
          "lightsail:DeleteBucketAccessKey",
        ],
        resources: [bucket.attrBucketArn],
      }),
    );
    handler.addToRolePolicy(
      new PolicyStatement({
        actions: ["ssm:GetParameter"],
        resources: [
          parameterArn(
            stack.partition,
            uploadConfig.region,
            stack.account,
            uploadConfig.authKeyParameterName,
          ),
        ],
      }),
    );
    handler.executeAfter(bucket);
    return handler;
  } finally {
    rmSync(assetDirectory, { recursive: true, force: true });
  }
};
