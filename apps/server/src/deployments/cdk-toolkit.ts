import { Context, Effect, Layer } from "effect";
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
  type SynthOptions,
  type ToolkitOptions,
} from "@aws-cdk/toolkit-lib";
import {
  buildOpenCodeBazookApp,
  type BuildOpenCodeBazookAppInput,
  type BuiltOpenCodeBazookApp,
  type Ec2ClientLike,
  type ResolvedConfig,
} from "@opencode-bazook/infra";
import {
  type DeploymentEventLevel,
  type DeploymentOutputs,
  type DeploymentPhase,
} from "@opencode-bazook/contracts";
import type { AwsClientConfig } from "../aws/client.ts";
import { resolveInfraAssetsDir } from "./assets.ts";
import { CdkToolkitError, mapToolkitError } from "./cdk-toolkit-error.ts";
import {
  createDefaultCloudFormationClient,
  deleteStackIfPresent,
  fetchStackOutputs,
  lookupStack,
  waitForStackDeletion,
  type CloudFormationClientLike,
} from "./cloudformation.ts";
import { createDefaultEc2Client } from "./ec2.ts";
import type { DeploymentIdentity } from "./identity.ts";
import { createToolkitIoHost, createToolkitOptions } from "./toolkit-io.ts";

export { CdkToolkitError } from "./cdk-toolkit-error.ts";
export {
  createDefaultCloudFormationClient,
  fetchStackOutputs,
  type CloudFormationClientLike,
  type CloudFormationDescribeStacksResult,
  type CloudFormationOutputLike,
  type CloudFormationStackLike,
} from "./cloudformation.ts";
export { createDefaultEc2Client } from "./ec2.ts";
export {
  createToolkitIoHost,
  createToolkitOptions,
  mapIoLevel,
} from "./toolkit-io.ts";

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

const CDK_BOOTSTRAP_STACK_NAME = "CDKToolkit";
const BOOTSTRAP_CHECK_ERROR_PREFIX = "Unable to check CDK bootstrap stack: ";
const BOOTSTRAP_ERROR_PREFIX = "CDK bootstrap failed: ";
const SYNTH_ERROR_PREFIX = "Synthesis failed: ";
const DEPLOY_ERROR_PREFIX = "Deployment failed: ";
const OUTPUTS_ERROR_PREFIX =
  "The stack may have deployed successfully, but its outputs are unavailable: ";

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
      yield* deleteStackIfPresent(cloudFormation, stackId);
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
