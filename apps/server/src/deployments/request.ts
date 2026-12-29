import { Result } from "effect";
import type {
  AwsIdentity,
  DeploymentRequest,
} from "@opencode-bazook/contracts";
import {
  CONFIG_CONTEXT_KEYS,
  loadConfig,
  stackNameFor,
  type ResolvedConfig,
} from "@opencode-bazook/infra";

export interface ValidatedDeploymentInput {
  readonly deploymentId: string;
  readonly stackId: string;
  readonly account: string;
  readonly region: string;
  readonly profile: string | null;
  readonly config: ResolvedConfig;
  readonly context: Readonly<Record<string, unknown>>;
}

/**
 * Validate a decoded deployment request against the authoritative infra
 * configuration schema. Request shape is already decoded by the contract.
 * Account always comes from the active identity; region comes from the request
 * or identity default. The Local connector generates the Deployment id before
 * validation and injects it into infra context; the stack name is derived from
 * it.
 */
export const validateDeploymentRequest = (
  request: DeploymentRequest,
  identity: AwsIdentity,
  deploymentId: string,
): Result.Result<ValidatedDeploymentInput, string> => {
  const region = request.region ?? identity.defaultRegion;

  const context: Record<string, unknown> = { deploymentId };
  for (const key of CONFIG_CONTEXT_KEYS) {
    if (key === "deploymentId") {
      continue;
    }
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
    deploymentId,
    stackId: stackNameFor(deploymentId),
    account: identity.account,
    region,
    profile: identity.profile,
    config,
    context,
  });
};
