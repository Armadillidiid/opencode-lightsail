import { Context, Effect, Layer, Schema } from "effect";
import {
  BaseCredentials,
  BootstrapEnvironments,
  StackSelectionStrategy,
  Toolkit,
  type AssemblyBuilder,
  type AssemblyBuilderProps,
  type BootstrapOptions,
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
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { Construct } from "constructs";
import {
  buildOpenCodeBazookApp,
  type BuildOpenCodeBazookAppInput,
  type Ec2ClientLike,
  type ResolvedConfig,
} from "@opencode-bazook/infra";
import {
  DeploymentErrorKind,
  type DeploymentEventLevel,
  type DeploymentOutputs,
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
  ): Promise<ICloudAssemblySource & { dispose(): Promise<void> }>;
  deploy(cx: ICloudAssemblySource, options?: DeployOptions): Promise<unknown>;
}

export interface InfraAppLike {
  readonly app: { synth(): { readonly directory: string } };
  readonly stack: Construct;
}

export type OpenCodeBazookAppBuilder = (
  input: BuildOpenCodeBazookAppInput,
) => Promise<InfraAppLike>;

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

export const createCredentialsProvider = (profile: string | null) =>
  profile === null
    ? fromNodeProviderChain()
    : fromNodeProviderChain({ profile });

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

const toolkitError = (
  kind: DeploymentErrorKind,
  prefix: string,
  error: unknown,
  preserveExisting = true,
): CdkToolkitError => {
  if (preserveExisting && error instanceof CdkToolkitError) return error;
  return new CdkToolkitError({
    kind,
    message: prefix + errorMessage(error),
    cause: error,
  });
};

const bootstrapCheckError = (error: unknown): CdkToolkitError =>
  toolkitError("bootstrap", "Unable to check CDK bootstrap stack: ", error);

const bootstrapError = (error: unknown): CdkToolkitError =>
  toolkitError("bootstrap", "CDK bootstrap failed: ", error);

const requiredOutputs = [
  "PublicIp",
  "BucketName",
  "Hostname",
  "InstanceName",
  "OpenCodeUrl",
] as const;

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
  const missing = requiredOutputs.filter((key) => !values.has(key));
  if (missing.length > 0) {
    throw new Error("missing stack outputs: " + missing.join(", "));
  }
  const requiredValue = (key: (typeof requiredOutputs)[number]): string => {
    const value = values.get(key);
    if (value === undefined) {
      throw new Error("missing stack outputs: " + key);
    }
    return value;
  };
  return {
    PublicIp: requiredValue("PublicIp"),
    BucketName: requiredValue("BucketName"),
    Hostname: requiredValue("Hostname"),
    InstanceName: requiredValue("InstanceName"),
    OpenCodeUrl: requiredValue("OpenCodeUrl"),
  };
};

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const synthError = (error: unknown): CdkToolkitError =>
  toolkitError("synth", "Synthesis failed: ", error);

const deployError = (error: unknown): CdkToolkitError =>
  toolkitError("deploy", "Deployment failed: ", error);

const outputsError = (error: unknown): CdkToolkitError =>
  toolkitError(
    "outputs",
    "The stack may have deployed successfully, but its outputs are unavailable: ",
    error,
    false,
  );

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

  return {
    deploy: Effect.fn("CdkToolkit.deploy")(function* (input) {
      const cloudFormation = createCloudFormationClient({
        region: input.region,
        profile: input.profile,
      });
      const bootstrapCheck = yield* Effect.promise(async () => {
        try {
          const response = await cloudFormation.send(
            new DescribeStacksCommand({
              StackName: CDK_BOOTSTRAP_STACK_NAME,
            }),
          );
          return {
            kind: "result" as const,
            exists: (response.Stacks?.length ?? 0) > 0,
          };
        } catch (error) {
          return { kind: "error" as const, error };
        }
      });
      let needsBootstrap = false;
      if (bootstrapCheck.kind === "error") {
        if (!isMissingBootstrapStack(bootstrapCheck.error)) {
          yield* input.onPhase("bootstrapping");
          return yield* Effect.fail(bootstrapCheckError(bootstrapCheck.error));
        }
        needsBootstrap = true;
      } else if (!bootstrapCheck.exists) {
        needsBootstrap = true;
      }

      const ioHost = createToolkitIoHost(input.onEvent);
      const toolkit = yield* Effect.try({
        try: () =>
          createToolkit(
            createToolkitOptions({
              profile: input.profile,
              ioHost,
              baseCredentials: deps.baseCredentials,
            }),
          ),
        catch: synthError,
      });

      if (needsBootstrap) {
        yield* input.onPhase("bootstrapping");
        const environments = createBootstrapEnvironments(
          input.account,
          input.region,
        );
        yield* Effect.tryPromise({
          try: () => toolkit.bootstrap(environments),
          catch: bootstrapError,
        });
      }

      const selector = {
        strategy: StackSelectionStrategy.PATTERN_MUST_MATCH,
        patterns: [input.stackId],
      };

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
              if (!(built.stack instanceof Construct)) {
                throw new Error(
                  "Infrastructure builder did not return a CDK construct",
                );
              }
              return built.app.synth();
            },
            { clobberEnv: false, resolveDefaultEnvironment: false },
          ),
        catch: synthError,
      });

      const assembly = yield* Effect.tryPromise({
        try: () =>
          toolkit.synth(source, {
            stacks: selector,
            validateStacks: true,
          }),
        catch: synthError,
      });

      return yield* Effect.gen(function* () {
        yield* input.onPhase("deploying");
        yield* Effect.tryPromise({
          try: () =>
            toolkit.deploy(assembly, {
              stacks: selector,
              rollback: true,
            }),
          catch: deployError,
        });

        yield* input.onPhase("finalizing");
        return yield* Effect.tryPromise({
          try: () => fetchStackOutputs(cloudFormation, input.stackId),
          catch: outputsError,
        });
      }).pipe(
        Effect.ensuring(
          Effect.tryPromise(() => assembly.dispose()).pipe(Effect.ignore),
        ),
      );
    }),
  };
};

export const CdkToolkitLive: Layer.Layer<CdkToolkit> = Layer.sync(
  CdkToolkit,
  () => createCdkToolkitAdapter(),
);
