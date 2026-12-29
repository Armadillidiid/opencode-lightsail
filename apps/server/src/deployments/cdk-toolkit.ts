import { Context, Effect, Layer, Schema } from "effect";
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
  DescribeStacksCommand,
} from "@aws-sdk/client-cloudformation";
import { EC2Client } from "@aws-sdk/client-ec2";
import {
  createCredentialChain,
  fromEnv,
  fromIni,
  fromNodeProviderChain,
} from "@aws-sdk/credential-providers";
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
import { resolveInfraAssetsDir } from "./assets.ts";

export class CdkToolkitError extends Schema.TaggedError<CdkToolkitError>()(
  "CdkToolkitError",
  {
    kind: DeploymentErrorKind,
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

export interface CdkToolkitDeploymentInput {
  readonly stackId: string;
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

export interface CdkToolkitAdapter {
  readonly deploy: (
    input: CdkToolkitDeploymentInput,
  ) => Effect.Effect<DeploymentOutputs, CdkToolkitError>;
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

export interface AwsClientConfig {
  readonly region: string;
  readonly profile: string | null;
}

export interface CloudFormationOutputLike {
  readonly OutputKey?: string | undefined;
  readonly OutputValue?: string | undefined;
}

export interface CloudFormationStackLike {
  readonly Outputs?: readonly CloudFormationOutputLike[] | undefined;
}

export interface CloudFormationClientLike {
  send(command: DescribeStacksCommand): Promise<{
    readonly Stacks?: readonly CloudFormationStackLike[] | undefined;
  }>;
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
}

export const createCredentialsProvider = (profile: string | null) => {
  if (profile !== null) {
    return fromIni({ profile, ignoreCache: true });
  }
  const envProfile = process.env.AWS_PROFILE || process.env.AWS_DEFAULT_PROFILE;
  if (envProfile === undefined || envProfile.length === 0) {
    return fromNodeProviderChain();
  }
  return createCredentialChain(
    fromEnv(),
    fromNodeProviderChain({ profile: envProfile }),
  );
};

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
    send: (command) => client.send(command),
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
const OUTPUTS_ERROR_PREFIX =
  "The stack may have deployed successfully, but its outputs are unavailable: ";

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const errorName = (error: unknown): string => {
  if (typeof error !== "object" || error === null || !("name" in error)) {
    return "";
  }
  return typeof error.name === "string" ? error.name : "";
};

const isMissingBootstrapStack = (error: unknown): boolean => {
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

const checkBootstrapStack = (
  cloudFormation: CloudFormationClientLike,
): Effect.Effect<"present" | "missing", CdkToolkitError> =>
  Effect.tryPromise({
    try: () =>
      cloudFormation.send(
        new DescribeStacksCommand({ StackName: CDK_BOOTSTRAP_STACK_NAME }),
      ),
    catch: (error) => ({ error }),
  }).pipe(
    Effect.map((response): "present" | "missing" =>
      (response.Stacks?.length ?? 0) > 0 ? "present" : "missing",
    ),
    Effect.catch(({ error }) =>
      isMissingBootstrapStack(error)
        ? Effect.succeed("missing" as const)
        : Effect.fail(
            mapToolkitError("bootstrap", BOOTSTRAP_CHECK_ERROR_PREFIX)(error),
          ),
    ),
  );

export const fetchStackOutputs = async (
  client: CloudFormationClientLike,
  stackId: string,
): Promise<DeploymentOutputs> => {
  const response = await client.send(
    new DescribeStacksCommand({ StackName: stackId }),
  );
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
                stackId: input.stackId,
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
        try: () => fetchStackOutputs(cloudFormation, input.stackId),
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
      const selector = stackSelector(input.stackId);
      const assembly = yield* synthesize(input, toolkit, selector);
      return yield* deployAndFetchOutputs(
        input,
        toolkit,
        assembly,
        cloudFormation,
        selector,
      ).pipe(Effect.ensuring(disposeAssembly(assembly)));
    }),
  };
};

export const CdkToolkitLive: Layer.Layer<CdkToolkit> = Layer.sync(
  CdkToolkit,
  () => createCdkToolkitAdapter(),
);
