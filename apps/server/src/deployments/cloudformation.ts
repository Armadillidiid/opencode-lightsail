import { Duration, Effect, Result, Schema } from "effect";
import {
  CloudFormationClient,
  DeleteStackCommand,
  DescribeStacksCommand,
} from "@aws-sdk/client-cloudformation";
import { DeploymentOutputs } from "@opencode-bazook/contracts";
import {
  createCredentialsProvider,
  errorMessage,
  errorName,
  type AwsClientConfig,
} from "../aws/client.ts";
import { CdkToolkitError, mapToolkitError } from "./cdk-toolkit-error.ts";

export interface CloudFormationOutputLike {
  readonly OutputKey?: string | undefined;
  readonly OutputValue?: string | undefined;
}

export interface CloudFormationStackLike {
  readonly Outputs?: readonly CloudFormationOutputLike[] | undefined;
  readonly StackStatus?: string | undefined;
}

export interface CloudFormationDescribeStacksResult {
  readonly Stacks?: readonly CloudFormationStackLike[] | undefined;
}

export interface CloudFormationClientLike {
  describeStacks(stackId: string): Promise<CloudFormationDescribeStacksResult>;
  deleteStack(stackId: string): Promise<void>;
}

export const createDefaultCloudFormationClient = ({
  region,
  profile,
}: AwsClientConfig): CloudFormationClientLike => {
  const client = new CloudFormationClient({
    region,
    credentials: createCredentialsProvider(profile),
  });
  return {
    describeStacks: (stackId) =>
      client.send(new DescribeStacksCommand({ StackName: stackId })),
    deleteStack: async (stackId) => {
      await client.send(new DeleteStackCommand({ StackName: stackId }));
    },
  };
};

const DELETE_ERROR_PREFIX = "Stack deletion failed: ";

const isMissingStackError = (error: unknown): boolean => {
  const name = errorName(error);
  const message = errorMessage(error);
  if (/stack with id .+ does not exist/i.test(message)) {
    return true;
  }
  return name === "ValidationError" && /does not exist/i.test(message);
};

export type StackLookup =
  | { readonly kind: "missing" }
  | {
      readonly kind: "present";
      readonly response: CloudFormationDescribeStacksResult;
    };

/**
 * Describes a stack while classifying the AWS "does not exist" validation
 * error as an explicit missing result. Other failures remain errors.
 */
export const lookupStack = (
  cloudFormation: CloudFormationClientLike,
  stackId: string,
): Effect.Effect<StackLookup, unknown> =>
  Effect.tryPromise({
    try: () => cloudFormation.describeStacks(stackId),
    catch: (error) => error,
  }).pipe(
    Effect.map((response): StackLookup => ({ kind: "present", response })),
    Effect.catch((error) =>
      isMissingStackError(error)
        ? Effect.succeed({ kind: "missing" } as const)
        : Effect.fail(error),
    ),
  );

export const deleteStackIfPresent = (
  cloudFormation: CloudFormationClientLike,
  stackId: string,
): Effect.Effect<void, CdkToolkitError> =>
  Effect.tryPromise({
    try: async () => {
      await cloudFormation.deleteStack(stackId);
    },
    catch: (error) => error,
  }).pipe(
    Effect.catch((error) =>
      isMissingStackError(error)
        ? Effect.void
        : Effect.fail(mapToolkitError("delete", DELETE_ERROR_PREFIX)(error)),
    ),
  );

export const fetchStackOutputs = async (
  client: CloudFormationClientLike,
  stackId: string,
): Promise<DeploymentOutputs> => {
  const response = await client.describeStacks(stackId);
  const stack = response.Stacks?.[0];
  if (stack === undefined) {
    throw new Error('Stack "' + stackId + '" was not found');
  }
  const values = new Map<string, string>();
  for (const output of stack.Outputs ?? []) {
    if (
      typeof output.OutputKey === "string" &&
      typeof output.OutputValue === "string"
    ) {
      values.set(output.OutputKey, output.OutputValue);
    }
  }
  const missing = Object.keys(DeploymentOutputs.fields).filter(
    (key) => !values.has(key),
  );
  if (missing.length > 0) {
    throw new Error("missing stack outputs: " + missing.join(", "));
  }
  return Schema.decodeUnknownSync(DeploymentOutputs)(
    Object.fromEntries(values),
  );
};

export const waitForStackDeletion = (options: {
  readonly cloudFormation: CloudFormationClientLike;
  readonly stackId: string;
  readonly intervalMs: number;
  readonly maxAttempts: number;
}): Effect.Effect<void, CdkToolkitError> =>
  Effect.gen(function* () {
    for (let attempt = 1; attempt <= options.maxAttempts; attempt += 1) {
      const result = yield* Effect.result(
        lookupStack(options.cloudFormation, options.stackId),
      );
      if (Result.isFailure(result)) {
        return yield* Effect.fail(
          mapToolkitError("delete", DELETE_ERROR_PREFIX)(result.failure),
        );
      }
      if (result.success.kind === "missing") {
        return;
      }
      const stack = result.success.response.Stacks?.[0];
      if (stack === undefined) {
        return;
      }
      if (stack.StackStatus === "DELETE_COMPLETE") {
        return;
      }
      if (stack.StackStatus === "DELETE_FAILED") {
        return yield* Effect.fail(
          new CdkToolkitError({
            kind: "delete",
            message:
              DELETE_ERROR_PREFIX +
              "CloudFormation stack status is DELETE_FAILED",
          }),
        );
      }
      if (attempt < options.maxAttempts) {
        yield* Effect.sleep(Duration.millis(options.intervalMs));
      }
    }
    return yield* Effect.fail(
      new CdkToolkitError({
        kind: "delete",
        message: DELETE_ERROR_PREFIX + "Timed out waiting for stack deletion",
      }),
    );
  });
