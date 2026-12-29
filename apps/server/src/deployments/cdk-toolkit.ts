import { Context, Duration, Effect, Layer, Result, Schema } from "effect";
import {
  BaseCredentials,
  BootstrapEnvironments,
  StackSelectionStrategy,
  Toolkit,
  type AssemblyBuilder,
  type AssemblyBuilderProps,
  type BootstrapOptions,
  type CachedCloudAssembly,
  type DeployOptions,
  type FromAssemblyBuilderOptions,
  type ICloudAssemblySource,
  type IIoHost,
  type IoMessage,
  type IoRequest,
  type SynthOptions,
  type ToolkitOptions,
} from "@aws-cdk/toolkit-lib";
import {
  CloudFormationClient,
  DeleteStackCommand,
  DescribeStacksCommand,
} from "@aws-sdk/client-cloudformation";
import { EC2Client } from "@aws-sdk/client-ec2";
import {
  buildOpenCodeBazookApp,
  type BuildOpenCodeBazookAppInput,
  type BuiltOpenCodeBazookApp,
  type Ec2ClientLike,
  type ResolvedConfig,
} from "@opencode-bazook/infra";
import {
  DeploymentErrorKind,
  DeploymentOutputs,
  type DeploymentEventLevel,
  type DeploymentPhase,
} from "@opencode-bazook/contracts";
import { errorMessage, errorName } from "../aws/client.ts";
import {
  createCredentialsProvider,
  type AwsClientConfig,
} from "../aws/client.ts";
import { resolveInfraAssetsDir } from "./assets.ts";
import type { DeploymentIdentity } from "./identity.ts";

export class CdkToolkitError extends Schema.TaggedError<CdkToolkitError>()(
  "CdkToolkitError",
  {
    kind: DeploymentErrorKind,
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

export interface CdkToolkitDeploymentInput {
  readonly identity: DeploymentIdentity;
  readonly account: string;
  readonly region: string;
  readonly profile: string | null;
  readonly config: ResolvedConfig;
  readonly context: Readonly<Record<string, unknown>>;
  readonly onPhase: (phase: DeploymentPhase) => Effect.Effect<void>;
  readonly onEvent: (
    level: DeploymentEventLevel,
    message: string,
  ) => Effect.Effect<void>;
}

export interface CdkToolkitDeleteInput {
  readonly identity: DeploymentIdentity;
  readonly region: string;
  readonly profile: string | null;
}

export interface CdkToolkitAdapter {
  readonly deploy: (
    input: CdkToolkitDeploymentInput,
  ) => Effect.Effect<DeploymentOutputs, CdkToolkitError>;
  readonly delete: (
    input: CdkToolkitDeleteInput,
  ) => Effect.Effect<void, CdkToolkitError>;
}

export class CdkToolkit extends Context.Service<
  CdkToolkit,
  CdkToolkitAdapter
>()("opencode-bazook/server/CdkToolkit") {}

export interface ToolkitClient {
  bootstrap(
    environments: BootstrapEnvironments,
    options?: BootstrapOptions,
  ): Promise<unknown>;
  fromAssemblyBuilder(
    builder: AssemblyBuilder,
    props?: FromAssemblyBuilderOptions,
  ): Promise<ICloudAssemblySource>;
  synth(
    cx: ICloudAssemblySource,
    options?: SynthOptions,
  ): Promise<CachedCloudAssembly>;
  deploy(cx: ICloudAssemblySource, options?: DeployOptions): Promise<unknown>;
}

export type OpenCodeBazookAppBuilder = (
  input: BuildOpenCodeBazookAppInput,
) => Promise<Pick<BuiltOpenCodeBazookApp, "app" | "stack">>;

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

export interface CdkToolkitAdapterDeps {
  readonly createToolkit?: (options: ToolkitOptions) => ToolkitClient;
  readonly baseCredentials?: Pick<typeof BaseCredentials, "awsCliCompatible">;
  readonly buildApp?: OpenCodeBazookAppBuilder;
  readonly createEc2Client?: (config: AwsClientConfig) => Ec2ClientLike;
  readonly createCloudFormationClient?: (
    config: AwsClientConfig,
  ) => CloudFormationClientLike;
  readonly createBootstrapEnvironments?: (
    account: string,
    region: string,
  ) => BootstrapEnvironments;
  readonly resolveAssetsDir?: () => string;
  readonly deletePollIntervalMs?: number;
  readonly deletePollMaxAttempts?: number;
}

export const createDefaultEc2Client = ({
  region,
  profile,
}: AwsClientConfig): Ec2ClientLike => {
  const client = new EC2Client({
    region,
    credentials: createCredentialsProvider(profile),
  });
  return {
    send: async (command) => {
      const response = await client.send(command);
      return response;
    },
  };
};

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

export const createToolkitOptions = (options: {
  readonly profile: string | null;
  readonly ioHost: IIoHost;
  readonly baseCredentials?: Pick<typeof BaseCredentials, "awsCliCompatible">;
}): ToolkitOptions => {
  const baseCredentials = options.baseCredentials ?? BaseCredentials;
  return {
    ioHost: options.ioHost,
    color: false,
    emojis: false,
    sdkConfig: {
      baseCredentials:
        options.profile === null
          ? baseCredentials.awsCliCompatible()
          : baseCredentials.awsCliCompatible({ profile: options.profile }),
    },
  };
};

export const mapIoLevel = (
  level: IoMessage<unknown>["level"],
): DeploymentEventLevel => {
  if (level === "error") return "error";
  if (level === "warn") return "warn";
  return "info";
};

/**
 * IoHost adapter that bridges Toolkit notifications and requests into
 * Deployment events without prompting. Requests are answered with their
 * default response (auto-approval for deploy confirmation).
 */
export const createToolkitIoHost = (
  onEvent: CdkToolkitDeploymentInput["onEvent"],
): IIoHost => {
  const emit = (level: IoMessage<unknown>["level"], message: string) =>
    message.length === 0
      ? Promise.resolve()
      : Effect.runPromise(onEvent(mapIoLevel(level), message));

  return {
    notify: async (message) => {
      await emit(message.level, message.message);
    },
    requestResponse: async <T>(message: IoRequest<unknown, T>): Promise<T> => {
      await emit(message.level, message.message);
      return message.defaultResponse;
    },
  };
};

const CDK_BOOTSTRAP_STACK_NAME = "CDKToolkit";
const BOOTSTRAP_CHECK_ERROR_PREFIX = "Unable to check CDK bootstrap stack: ";
const BOOTSTRAP_ERROR_PREFIX = "CDK bootstrap failed: ";
const SYNTH_ERROR_PREFIX = "Synthesis failed: ";
const DEPLOY_ERROR_PREFIX = "Deployment failed: ";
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

const mapToolkitError =
  (kind: DeploymentErrorKind, prefix: string, preserveExisting = true) =>
  (error: unknown): CdkToolkitError =>
    preserveExisting && error instanceof CdkToolkitError
      ? error
      : new CdkToolkitError({
          kind,
          message: prefix + errorMessage(error),
          cause: error,
        });

type StackLookup =
  | { readonly kind: "missing" }
  | {
      readonly kind: "present";
      readonly response: CloudFormationDescribeStacksResult;
    };

/**
 * Describes a stack while classifying the AWS "does not exist" validation
 * error as an explicit missing result. Other failures remain errors.
 */
const lookupStack = (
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

const deleteStackIfPresent = (
  cloudFormation: CloudFormationClientLike,
  stackId: string,
): Effect.Effect<void, unknown> =>
  Effect.tryPromise({
    try: async () => {
      await cloudFormation.deleteStack(stackId);
    },
    catch: (error) => error,
  }).pipe(
    Effect.catch((error) =>
      isMissingStackError(error) ? Effect.void : Effect.fail(error),
    ),
  );

const checkBootstrapStack = (
  cloudFormation: CloudFormationClientLike,
): Effect.Effect<"present" | "missing", CdkToolkitError> =>
  Effect.gen(function* () {
    const lookup = yield* lookupStack(
      cloudFormation,
      CDK_BOOTSTRAP_STACK_NAME,
    ).pipe(
      Effect.catch((error) =>
        Effect.fail(
          mapToolkitError("bootstrap", BOOTSTRAP_CHECK_ERROR_PREFIX)(error),
        ),
      ),
    );
    if (lookup.kind === "missing") {
      return "missing";
    }
    return (lookup.response.Stacks?.length ?? 0) > 0 ? "present" : "missing";
  });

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

const stackSelector = (stackId: string) => ({
  strategy: StackSelectionStrategy.PATTERN_MUST_MATCH,
  patterns: [stackId],
});

const ensureBootstrap = (options: {
  readonly input: CdkToolkitDeploymentInput;
  readonly cloudFormation: CloudFormationClientLike;
  readonly createToolkit: () => Effect.Effect<ToolkitClient, CdkToolkitError>;
  readonly createBootstrapEnvironments: (
    account: string,
    region: string,
  ) => BootstrapEnvironments;
}): Effect.Effect<ToolkitClient, CdkToolkitError> =>
  Effect.gen(function* () {
    const bootstrapState = yield* checkBootstrapStack(
      options.cloudFormation,
    ).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          yield* options.input.onPhase("bootstrapping");
          return yield* Effect.fail(error);
        }),
      ),
    );
    const toolkit = yield* options.createToolkit();
    if (bootstrapState === "present") {
      return toolkit;
    }
    yield* options.input.onPhase("bootstrapping");
    const environments = options.createBootstrapEnvironments(
      options.input.account,
      options.input.region,
    );
    yield* Effect.tryPromise({
      try: () => toolkit.bootstrap(environments),
      catch: mapToolkitError("bootstrap", BOOTSTRAP_ERROR_PREFIX),
    });
    return toolkit;
  });

const waitForStackDeletion = (options: {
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

export const createCdkToolkitAdapter = (
  deps: CdkToolkitAdapterDeps = {},
): CdkToolkitAdapter => {
  const createToolkit =
    deps.createToolkit ?? ((options) => new Toolkit(options));
  const buildApp: OpenCodeBazookAppBuilder =
    deps.buildApp ?? buildOpenCodeBazookApp;
  const createEc2Client = deps.createEc2Client ?? createDefaultEc2Client;
  const createCloudFormationClient =
    deps.createCloudFormationClient ?? createDefaultCloudFormationClient;
  const createBootstrapEnvironments =
    deps.createBootstrapEnvironments ??
    ((account: string, region: string) =>
      BootstrapEnvironments.fromList(["aws://" + account + "/" + region]));
  const resolveAssetsDir = deps.resolveAssetsDir ?? resolveInfraAssetsDir;
  const deletePollIntervalMs = deps.deletePollIntervalMs ?? 2000;
  const deletePollMaxAttempts = deps.deletePollMaxAttempts ?? 300;

  const createToolkitFor = (input: CdkToolkitDeploymentInput) =>
    Effect.try({
      try: () =>
        createToolkit(
          createToolkitOptions({
            profile: input.profile,
            ioHost: createToolkitIoHost(input.onEvent),
            baseCredentials: deps.baseCredentials,
          }),
        ),
      catch: mapToolkitError("synth", SYNTH_ERROR_PREFIX),
    });

  const synthesize = (
    input: CdkToolkitDeploymentInput,
    toolkit: ToolkitClient,
    selector: ReturnType<typeof stackSelector>,
  ): Effect.Effect<CachedCloudAssembly, CdkToolkitError> =>
    Effect.gen(function* () {
      yield* input.onPhase("synthesizing");
      const source = yield* Effect.tryPromise({
        try: () =>
          toolkit.fromAssemblyBuilder(
            async (props: AssemblyBuilderProps) => {
              const ec2Client = createEc2Client({
                region: input.region,
                profile: input.profile,
              });
              const built = await buildApp({
                context: { ...(props.context ?? {}), ...input.context },
                config: input.config,
                environment: {
                  account: input.account,
                  region: input.region,
                },
                ec2Client,
                assetsDir: resolveAssetsDir(),
                outdir: props.outdir,
              });
              return built.app.synth();
            },
            { clobberEnv: false, resolveDefaultEnvironment: false },
          ),
        catch: mapToolkitError("synth", SYNTH_ERROR_PREFIX),
      });
      return yield* Effect.tryPromise({
        try: () =>
          toolkit.synth(source, {
            stacks: selector,
            validateStacks: true,
          }),
        catch: mapToolkitError("synth", SYNTH_ERROR_PREFIX),
      });
    });

  const deployAndFetchOutputs = (
    input: CdkToolkitDeploymentInput,
    toolkit: ToolkitClient,
    assembly: CachedCloudAssembly,
    cloudFormation: CloudFormationClientLike,
    selector: ReturnType<typeof stackSelector>,
  ): Effect.Effect<DeploymentOutputs, CdkToolkitError> =>
    Effect.gen(function* () {
      yield* input.onPhase("deploying");
      yield* Effect.tryPromise({
        try: () =>
          toolkit.deploy(assembly, {
            stacks: selector,
            rollback: true,
          }),
        catch: mapToolkitError("deploy", DEPLOY_ERROR_PREFIX),
      });

      yield* input.onPhase("finalizing");
      return yield* Effect.tryPromise({
        try: () => fetchStackOutputs(cloudFormation, input.identity.stackId),
        catch: mapToolkitError("outputs", OUTPUTS_ERROR_PREFIX, false),
      });
    });

  const disposeAssembly = (assembly: CachedCloudAssembly) =>
    Effect.tryPromise(() => assembly.dispose()).pipe(Effect.ignore);

  return {
    deploy: Effect.fn("CdkToolkit.deploy")(function* (input) {
      const cloudFormation = createCloudFormationClient({
        region: input.region,
        profile: input.profile,
      });
      const toolkit = yield* ensureBootstrap({
        input,
        cloudFormation,
        createToolkit: () => createToolkitFor(input),
        createBootstrapEnvironments,
      });
      const selector = stackSelector(input.identity.stackId);
      const assembly = yield* synthesize(input, toolkit, selector);
      return yield* deployAndFetchOutputs(
        input,
        toolkit,
        assembly,
        cloudFormation,
        selector,
      ).pipe(Effect.ensuring(disposeAssembly(assembly)));
    }),
    delete: Effect.fn("CdkToolkit.delete")(function* (input) {
      const cloudFormation = createCloudFormationClient({
        region: input.region,
        profile: input.profile,
      });
      const stackId = input.identity.stackId;
      const result = yield* Effect.result(
        deleteStackIfPresent(cloudFormation, stackId),
      );
      if (Result.isFailure(result)) {
        return yield* Effect.fail(
          mapToolkitError("delete", DELETE_ERROR_PREFIX)(result.failure),
        );
      }
      yield* waitForStackDeletion({
        cloudFormation,
        stackId,
        intervalMs: deletePollIntervalMs,
        maxAttempts: deletePollMaxAttempts,
      });
    }),
  };
};

export const CdkToolkitLive: Layer.Layer<CdkToolkit> = Layer.sync(
  CdkToolkit,
  () => createCdkToolkitAdapter(),
);
