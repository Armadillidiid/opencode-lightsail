import { Duration, Effect, Schema, Schedule } from "effect";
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
const OUTPUTS_ERROR_PREFIX =
  "The stack may have deployed successfully, but its outputs are unavailable: ";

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
 * error as an explicit missing result. Other failures are mapped to a typed
 * CdkToolkitError by the caller-supplied mapper, preserving the original AWS
 * error as the error cause.
 */
export const lookupStack = (
  cloudFormation: CloudFormationClientLike,
  stackId: string,
  mapFailure: (error: unknown) => CdkToolkitError,
): Effect.Effect<StackLookup, CdkToolkitError> =>
  Effect.tryPromise({
    try: () => cloudFormation.describeStacks(stackId),
    catch: (error) => error,
  }).pipe(
    Effect.map((response): StackLookup => ({ kind: "present", response })),
    Effect.mapError(mapFailure),
    Effect.catch((error) =>
      isMissingStackError(error.cause)
        ? Effect.succeed<StackLookup>({ kind: "missing" })
        : Effect.fail(error),
    ),
  );

export const deleteStackIfPresent = (
  cloudFormation: CloudFormationClientLike,
  stackId: string,
): Effect.Effect<void, CdkToolkitError> =>
  Effect.tryPromise({
    try: () => cloudFormation.deleteStack(stackId),
    catch: (error) => error,
  }).pipe(
    Effect.mapError(mapToolkitError("delete", DELETE_ERROR_PREFIX)),
    Effect.catch((error) =>
      isMissingStackError(error.cause) ? Effect.void : Effect.fail(error),
    ),
  );

export const fetchStackOutputs = (
  client: CloudFormationClientLike,
  stackId: string,
): Effect.Effect<DeploymentOutputs, CdkToolkitError> =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () => client.describeStacks(stackId),
      catch: (error) => error,
    }).pipe(Effect.mapError(mapToolkitError("outputs", OUTPUTS_ERROR_PREFIX)));
    const stack = response.Stacks?.[0];
    if (stack === undefined) {
      return yield* Effect.fail(
        new CdkToolkitError({
          kind: "outputs",
          message:
            OUTPUTS_ERROR_PREFIX + 'Stack "' + stackId + '" was not found',
        }),
      );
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
      return yield* Effect.fail(
        new CdkToolkitError({
          kind: "outputs",
          message:
            OUTPUTS_ERROR_PREFIX +
            "missing stack outputs: " +
            missing.join(", "),
        }),
      );
    }
    return yield* Schema.decodeUnknownEffect(DeploymentOutputs)(
      Object.fromEntries(values),
    ).pipe(
      Effect.mapError(
        (error) =>
          new CdkToolkitError({
            kind: "outputs",
            message: OUTPUTS_ERROR_PREFIX + errorMessage(error),
            cause: error,
          }),
      ),
    );
  });

class StackDeletionPending extends Schema.TaggedError<StackDeletionPending>()(
  "StackDeletionPending",
  {},
) {}

const deletionTimeoutError = (): CdkToolkitError =>
  new CdkToolkitError({
    kind: "delete",
    message: DELETE_ERROR_PREFIX + "Timed out waiting for stack deletion",
  });

const pollStackDeletion = (options: {
  readonly cloudFormation: CloudFormationClientLike;
  readonly stackId: string;
}): Effect.Effect<void, CdkToolkitError | StackDeletionPending> =>
  Effect.gen(function* () {
    const lookup = yield* lookupStack(
      options.cloudFormation,
      options.stackId,
      mapToolkitError("delete", DELETE_ERROR_PREFIX),
    );
    if (lookup.kind === "missing") {
      return;
    }
    const stack = lookup.response.Stacks?.[0];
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
    return yield* Effect.fail(new StackDeletionPending());
  });

export const waitForStackDeletion = (options: {
  readonly cloudFormation: CloudFormationClientLike;
  readonly stackId: string;
  readonly intervalMs: number;
  readonly maxAttempts: number;
}): Effect.Effect<void, CdkToolkitError> => {
  if (options.maxAttempts <= 0) {
    return Effect.fail(deletionTimeoutError());
  }
  const retrySchedule = Schedule.max([
    Schedule.spaced(Duration.millis(options.intervalMs)),
    Schedule.recurs(options.maxAttempts - 1),
  ]).pipe(
    Schedule.setInputType<CdkToolkitError | StackDeletionPending>(),
    Schedule.while(({ input }) => input instanceof StackDeletionPending),
  );
  return pollStackDeletion(options).pipe(
    Effect.retry(retrySchedule),
    Effect.catchTag("StackDeletionPending", () =>
      Effect.fail(deletionTimeoutError()),
    ),
  );
};
