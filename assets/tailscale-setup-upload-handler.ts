// Checked-in TypeScript source for the Tailscale deployment trigger handler.
// At synthesis it is stripped into plain ESM handler.mjs, so keep it
// erasable-only TypeScript (no enums, namespaces, or parameter properties);
// strip mode fails synth fast otherwise. The SDK imports are type-only so the
// runtime wrapper injects the real @aws-sdk/client-s3,
// @aws-sdk/client-ssm, and @aws-sdk/client-lightsail modules from the Lambda
// runtime.
import type {
  CreateBucketAccessKeyCommandInput,
  DeleteBucketAccessKeyCommandInput,
} from "@aws-sdk/client-lightsail";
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

export interface TailscaleSetupUploadDeps {
  readonly now?: () => number;
  readonly sleep?: (waitMs: number) => Promise<void>;
}

export type TailscaleSetupUploadHandler =
  () => Promise<TailscaleSetupUploadSummary>;

const RETRY_BUDGET_MS = 42_000;
const RETRY_BASE_DELAY_MS = 500;
const RETRY_MAX_DELAY_MS = 8_000;
const RETRY_MAX_ATTEMPTS = 10;

const RETRYABLE_S3_ERROR_CODES = new Set([
  "InvalidAccessKeyId",
  "SlowDown",
  "RequestTimeout",
  "Throttling",
  "ThrottlingException",
  "InternalError",
  "ServiceUnavailable",
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "ENOTFOUND",
  "ECONNREFUSED",
]);

const NON_RETRYABLE_S3_ERROR_CODES = new Set([
  "AccessDenied",
  "SignatureDoesNotMatch",
  "NoSuchBucket",
  "PermanentRedirect",
]);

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

const collectErrorCodes = (error: unknown): string[] => {
  if (typeof error !== "object" || error === null) return [];
  const codes: string[] = [];
  const add = (value: unknown): void => {
    if (typeof value === "string" && value.trim().length > 0) {
      codes.push(value.replace(/^.*#/, ""));
    }
  };
  if ("name" in error) add(error.name);
  if ("Code" in error) add(error.Code);
  if ("code" in error) add(error.code);
  if ("__type" in error) add(error.__type);
  if (
    "cause" in error &&
    typeof error.cause === "object" &&
    error.cause !== null
  ) {
    if ("name" in error.cause) add(error.cause.name);
    if ("Code" in error.cause) add(error.cause.Code);
    if ("code" in error.cause) add(error.cause.code);
  }
  return codes;
};

const errorStatusCode = (error: unknown): number | undefined => {
  if (typeof error !== "object" || error === null) return undefined;
  if (
    "$metadata" in error &&
    typeof error.$metadata === "object" &&
    error.$metadata !== null &&
    "httpStatusCode" in error.$metadata &&
    typeof error.$metadata.httpStatusCode === "number"
  ) {
    return error.$metadata.httpStatusCode;
  }
  if ("statusCode" in error && typeof error.statusCode === "number") {
    return error.statusCode;
  }
  if (
    "$response" in error &&
    typeof error.$response === "object" &&
    error.$response !== null &&
    "statusCode" in error.$response &&
    typeof error.$response.statusCode === "number"
  ) {
    return error.$response.statusCode;
  }
  return undefined;
};

const isRetryableS3Error = (error: unknown): boolean => {
  const codes = collectErrorCodes(error);
  if (codes.some((code) => NON_RETRYABLE_S3_ERROR_CODES.has(code))) {
    return false;
  }
  if (codes.some((code) => RETRYABLE_S3_ERROR_CODES.has(code))) {
    return true;
  }
  const statusCode = errorStatusCode(error);
  return statusCode !== undefined && statusCode >= 500;
};

const retryFailureCode = (error: unknown): string => {
  const codes = collectErrorCodes(error);
  const retryable = codes.find((code) => RETRYABLE_S3_ERROR_CODES.has(code));
  if (retryable !== undefined) return retryable;
  const statusCode = errorStatusCode(error);
  if (statusCode !== undefined) return `HTTP ${statusCode}`;
  return errorCode(error) || "unknown error";
};

const retryDelayMs = (failedAttempt: number): number => {
  const exponential = Math.min(
    RETRY_MAX_DELAY_MS,
    RETRY_BASE_DELAY_MS * 2 ** (failedAttempt - 1),
  );
  const jitter = 0.9 + Math.random() * 0.2;
  return Math.max(
    1,
    Math.min(RETRY_MAX_DELAY_MS, Math.floor(exponential * jitter)),
  );
};

const uploadExhaustionError = (
  bucket: string,
  key: string,
  attempts: number,
  elapsedMs: number,
  code: string,
): Error =>
  new Error(
    `S3 upload of "${key}" to Lightsail bucket "${bucket}" failed after ${attempts} attempt(s) over ${elapsedMs}ms with retryable error ${code}; bounded retry budget exhausted. Newly created Lightsail bucket access keys can take several seconds to propagate; verify the ephemeral key is active and redeploy.`,
  );

const putObjectWithRetry = async (
  send: () => Promise<PutObjectCommandOutput>,
  bucket: string,
  key: string,
  deadlineMs: number,
  now: () => number,
  sleep: (waitMs: number) => Promise<void>,
): Promise<PutObjectCommandOutput> => {
  const startedMs = now();
  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      return await send();
    } catch (error) {
      if (!isRetryableS3Error(error)) throw error;
      const code = retryFailureCode(error);
      const nowMs = now();
      const elapsedMs = Math.max(0, nowMs - startedMs);
      if (attempt >= RETRY_MAX_ATTEMPTS) {
        throw uploadExhaustionError(bucket, key, attempt, elapsedMs, code);
      }
      const remainingMs = deadlineMs - nowMs;
      if (remainingMs <= 0) {
        throw uploadExhaustionError(bucket, key, attempt, elapsedMs, code);
      }
      const waitMs = retryDelayMs(attempt);
      if (waitMs > remainingMs) {
        throw uploadExhaustionError(bucket, key, attempt, elapsedMs, code);
      }
      console.log(
        JSON.stringify({
          message: "Retrying S3 upload after retryable error",
          bucket,
          key,
          attempt,
          error: code,
          waitMs,
        }),
      );
      await sleep(waitMs);
    }
  }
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

const nonEmpty = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const defaultSleep = (waitMs: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, waitMs);
  });

export const createHandler =
  (
    config: TailscaleSetupUploadConfig,
    s3: typeof import("@aws-sdk/client-s3"),
    ssm: typeof import("@aws-sdk/client-ssm"),
    lightsail: typeof import("@aws-sdk/client-lightsail"),
    deps: TailscaleSetupUploadDeps = {},
  ): TailscaleSetupUploadHandler =>
  async () => {
    const now = deps.now ?? Date.now;
    const sleep = deps.sleep ?? defaultSleep;
    // Read the secret first so a missing, empty, or unreadable SecureString
    // fails before a bucket access key is created. Lightsail buckets do not
    // authorize IAM roles or bucket policies for S3 object writes, so uploads
    // use an ephemeral bucket access key created and deleted inside this run.
    const authKey = await readAuthKey(config, ssm);
    const lightsailClient = new lightsail.LightsailClient({
      region: config.region,
    });
    let accessKeyId: string | undefined;
    let summary: TailscaleSetupUploadSummary | undefined;
    let uploadFailed = false;
    let uploadError: unknown;
    let cleanupFailed = false;
    let cleanupCode = "";
    try {
      const createInput = {
        bucketName: config.bucketName,
      } satisfies CreateBucketAccessKeyCommandInput;
      const created = await lightsailClient.send(
        new lightsail.CreateBucketAccessKeyCommand(createInput),
      );
      accessKeyId = nonEmpty(created.accessKey?.accessKeyId);
      const secretAccessKey = nonEmpty(created.accessKey?.secretAccessKey);
      if (accessKeyId === undefined) {
        throw new Error(
          `Lightsail CreateBucketAccessKey for bucket "${config.bucketName}" in ${config.region} did not return an accessKeyId`,
        );
      }
      if (secretAccessKey === undefined) {
        throw new Error(
          `Lightsail CreateBucketAccessKey for bucket "${config.bucketName}" in ${config.region} did not return a secretAccessKey; cleanup of the created key "${accessKeyId}" will be attempted`,
        );
      }
      const status = created.accessKey?.status;
      if (typeof status === "string" && status !== "Active") {
        throw new Error(
          `Lightsail CreateBucketAccessKey for bucket "${config.bucketName}" in ${config.region} returned status "${status}"; expected "Active", and cleanup of the created key "${accessKeyId}" will be attempted`,
        );
      }
      console.log(
        JSON.stringify({
          message: "Created ephemeral Lightsail bucket access key",
          bucket: config.bucketName,
          accessKeyId,
        }),
      );
      const client = new s3.S3Client({
        region: config.region,
        credentials: { accessKeyId, secretAccessKey },
      });
      const retryDeadlineMs = now() + RETRY_BUDGET_MS;

      const authInput = {
        Bucket: config.bucketName,
        Key: config.authKeyObject,
        Body: Buffer.from(authKey, "utf8"),
        ContentType: "text/plain",
      } satisfies PutObjectCommandInput;
      const authResponse: PutObjectCommandOutput = await putObjectWithRetry(
        () => client.send(new s3.PutObjectCommand(authInput)),
        config.bucketName,
        config.authKeyObject,
        retryDeadlineMs,
        now,
        sleep,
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
      const response: PutObjectCommandOutput = await putObjectWithRetry(
        () => client.send(new s3.PutObjectCommand(setupInput)),
        config.bucketName,
        config.objectKey,
        retryDeadlineMs,
        now,
        sleep,
      );
      summary = {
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
    } catch (error) {
      uploadFailed = true;
      uploadError = error;
    } finally {
      if (accessKeyId !== undefined) {
        try {
          const deleteInput = {
            bucketName: config.bucketName,
            accessKeyId,
          } satisfies DeleteBucketAccessKeyCommandInput;
          await lightsailClient.send(
            new lightsail.DeleteBucketAccessKeyCommand(deleteInput),
          );
          console.log(
            JSON.stringify({
              message: "Deleted ephemeral Lightsail bucket access key",
              bucket: config.bucketName,
              accessKeyId,
            }),
          );
        } catch (cleanupError) {
          cleanupFailed = true;
          cleanupCode = errorCode(cleanupError);
          console.error(
            JSON.stringify({
              message:
                "Failed to delete ephemeral Lightsail bucket access key; delete it manually if it still exists",
              bucket: config.bucketName,
              accessKeyId,
              error: cleanupCode || "unknown",
              deleteCommand: `aws lightsail delete-bucket-access-key --bucket-name "${config.bucketName}" --access-key-id "${accessKeyId}" --region "${config.region}"`,
            }),
          );
        }
      }
    }
    // Never mask an upload or validation failure with a cleanup error, but
    // fail a successful upload if the ephemeral key could not be revoked.
    // Lightsail buckets allow at most two access keys.
    if (uploadFailed) throw uploadError;
    if (cleanupFailed) {
      throw new Error(
        `Uploaded the Tailscale setup objects but could not confirm deletion of ephemeral Lightsail bucket access key "${accessKeyId}" from bucket "${config.bucketName}" in ${config.region}: ${cleanupCode || "unknown error"}. Delete it manually with aws lightsail delete-bucket-access-key --bucket-name "${config.bucketName}" --access-key-id "${accessKeyId}" --region "${config.region}" because Lightsail buckets allow at most two access keys.`,
      );
    }
    if (summary === undefined) {
      throw new Error(
        `Tailscale setup upload for bucket "${config.bucketName}" did not produce a summary`,
      );
    }
    return summary;
  };
