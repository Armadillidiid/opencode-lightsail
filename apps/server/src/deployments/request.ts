import { Result } from "effect";
import {
  DeploymentStackId,
  RegionPattern,
  type AwsIdentity,
} from "@opencode-bazook/contracts";
import {
  CONFIG_CONTEXT_KEYS,
  loadConfig,
  type ResolvedConfig,
} from "@opencode-bazook/infra";
import { isSensitiveFieldName } from "../http/logging.ts";

const allowedRequestKeys = new Set<string>([
  ...CONFIG_CONTEXT_KEYS,
  "region",
  "stackId",
]);

export interface ValidatedDeploymentInput {
  readonly stackId: string;
  readonly account: string;
  readonly region: string;
  readonly profile: string | null;
  readonly config: ResolvedConfig;
  readonly context: Readonly<Record<string, unknown>>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Validate a deployment request statically against the contract request keys
 * and the authoritative infra configuration schema. Account always comes from
 * the active identity; region comes from the request or identity default.
 */
export const validateDeploymentRequest = (
  request: unknown,
  identity: AwsIdentity,
): Result.Result<ValidatedDeploymentInput, string> => {
  if (!isRecord(request)) {
    return Result.fail("Deployment request must be a JSON object");
  }

  for (const key of Object.keys(request)) {
    if (allowedRequestKeys.has(key)) {
      continue;
    }
    return Result.fail(
      isSensitiveFieldName(key)
        ? 'Deployment request field "' +
            key +
            '" is not allowed: secret-like fields are rejected'
        : 'Unknown deployment request field "' + key + '"',
    );
  }

  const stackId =
    request.stackId === undefined ? DeploymentStackId : request.stackId;
  if (typeof stackId !== "string" || stackId !== DeploymentStackId) {
    return Result.fail(
      "Deployment stackId " +
        JSON.stringify(stackId) +
        ' is not supported; only "' +
        DeploymentStackId +
        '" is accepted',
    );
  }

  const requestedRegion = request.region;
  const region =
    requestedRegion === undefined ? identity.defaultRegion : requestedRegion;
  if (typeof region !== "string" || !RegionPattern.test(region)) {
    return Result.fail(
      "Deployment region must be a valid AWS region, got " +
        JSON.stringify(region),
    );
  }

  const context: Record<string, unknown> = {};
  for (const key of CONFIG_CONTEXT_KEYS) {
    const value = request[key];
    if (value !== undefined) {
      context[key] = value;
    }
  }

  let config: ResolvedConfig;
  try {
    config = loadConfig((key) => context[key], {
      CDK_DEFAULT_ACCOUNT: identity.account,
      CDK_DEFAULT_REGION: region,
    });
  } catch (error) {
    return Result.fail(error instanceof Error ? error.message : String(error));
  }

  return Result.succeed({
    stackId,
    account: identity.account,
    region,
    profile: identity.profile,
    config,
    context,
  });
};
