// Checked-in TypeScript source for the Tailscale deployment trigger handler.
// At synthesis it is stripped into plain ESM handler.mjs, so keep it
// erasable-only TypeScript (no enums, namespaces, or parameter properties);
// strip mode fails synth fast otherwise. The SDK imports are type-only so the
// runtime wrapper injects the real @aws-sdk/client-s3 and
// @aws-sdk/client-ssm modules from the Lambda runtime.
import type {
  GetParameterCommandInput,
  GetParameterCommandOutput,
} from "@aws-sdk/client-ssm";
import type {
  PutObjectCommandInput,
  PutObjectCommandOutput,
} from "@aws-sdk/client-s3";

export interface TailscaleSetupUploadConfig {
  readonly bucketName: string;
  readonly authKeyObject: string;
  readonly authKeyParameterName: string;
  readonly objectKey: string;
  readonly region: string;
  readonly setupScript: string;
  readonly setupScriptSha256: string;
  readonly triggerInputSha256: string;
}

export interface TailscaleSetupUploadSummary {
  bucket: string;
  key: string;
  sha256: string;
  etag: string | undefined;
  authKey: {
    bucket: string;
    key: string;
  };
}

export type TailscaleSetupUploadHandler =
  () => Promise<TailscaleSetupUploadSummary>;

const errorCode = (error: unknown): string => {
  if (typeof error !== "object" || error === null) return "";
  const name =
    "name" in error && typeof error.name === "string" ? error.name : "";
  const code =
    "Code" in error && typeof error.Code === "string" ? error.Code : "";
  const type =
    "__type" in error && typeof error.__type === "string" ? error.__type : "";
  return (name || code || type).replace(/^.*#/, "");
};

const parameterFailure = (
  config: TailscaleSetupUploadConfig,
  reason: string,
): Error =>
  new Error(
    `Cannot read Tailscale auth key SecureString parameter "${config.authKeyParameterName}" in ${config.region}: ${reason}. Create or update it as a SecureString (for example: aws ssm put-parameter --name "${config.authKeyParameterName}" --type SecureString --value file://tailscale-auth.key --region "${config.region}") and redeploy.`,
  );

const readAuthKey = async (
  config: TailscaleSetupUploadConfig,
  ssm: typeof import("@aws-sdk/client-ssm"),
): Promise<string> => {
  const client = new ssm.SSMClient({ region: config.region });
  const input = {
    Name: config.authKeyParameterName,
    WithDecryption: true,
  } satisfies GetParameterCommandInput;
  let parameter: GetParameterCommandOutput;
  try {
    parameter = await client.send(new ssm.GetParameterCommand(input));
  } catch (error) {
    const code = errorCode(error);
    if (code === "ParameterNotFound") {
      throw parameterFailure(config, "parameter not found");
    }
    if (
      code.startsWith("KMS") ||
      code === "InvalidKeyId" ||
      code === "DisabledException"
    ) {
      throw parameterFailure(
        config,
        `KMS could not decrypt the SecureString (${code || "KMS error"}); expected the default AWS-managed aws/ssm key, or the parameter uses an unsupported customer-managed KMS key or hit a KMS failure`,
      );
    }
    if (
      code === "AccessDeniedException" ||
      code === "AccessDenied" ||
      code === "UnauthorizedOperation"
    ) {
      throw parameterFailure(
        config,
        "access denied reading the parameter; verify the deployment role can call ssm:GetParameter",
      );
    }
    throw parameterFailure(
      config,
      code ? `unreadable (${code})` : "unreadable",
    );
  }
  const value = parameter.Parameter?.Value;
  const type = parameter.Parameter?.Type;
  if (typeof type === "string" && type !== "SecureString") {
    throw parameterFailure(config, "parameter is not a SecureString");
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw parameterFailure(config, "parameter is missing or empty");
  }
  return value;
};

export const createHandler =
  (
    config: TailscaleSetupUploadConfig,
    s3: typeof import("@aws-sdk/client-s3"),
    ssm: typeof import("@aws-sdk/client-ssm"),
  ): TailscaleSetupUploadHandler =>
  async () => {
    const authKey = await readAuthKey(config, ssm);
    const client = new s3.S3Client({ region: config.region });

    const authInput = {
      Bucket: config.bucketName,
      Key: config.authKeyObject,
      Body: Buffer.from(authKey, "utf8"),
      ContentType: "text/plain",
    } satisfies PutObjectCommandInput;
    const authResponse: PutObjectCommandOutput = await client.send(
      new s3.PutObjectCommand(authInput),
    );
    console.log(
      JSON.stringify({
        message: "Tailscale auth key uploaded",
        bucket: config.bucketName,
        key: config.authKeyObject,
        etag: authResponse.ETag,
      }),
    );

    const setupInput = {
      Bucket: config.bucketName,
      Key: config.objectKey,
      Body: Buffer.from(config.setupScript, "utf8"),
      ContentType: "text/x-shellscript",
    } satisfies PutObjectCommandInput;
    const response: PutObjectCommandOutput = await client.send(
      new s3.PutObjectCommand(setupInput),
    );
    const summary: TailscaleSetupUploadSummary = {
      bucket: config.bucketName,
      key: config.objectKey,
      sha256: config.setupScriptSha256,
      etag: response.ETag,
      authKey: {
        bucket: config.bucketName,
        key: config.authKeyObject,
      },
    };
    console.log(
      JSON.stringify({
        message: "Tailscale setup script uploaded",
        ...summary,
      }),
    );
    return summary;
  };
