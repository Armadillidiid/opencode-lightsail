import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BaseCredentials,
  BootstrapEnvironments,
  CachedCloudAssembly,
  StackSelectionStrategy,
  type AssemblyBuilderProps,
  type BootstrapOptions,
  type DeployOptions,
  type FromAssemblyBuilderOptions,
  type ICloudAssemblySource,
  type IoMessage,
  type IoRequest,
  type IReadableCloudAssembly,
  type SynthOptions,
  type ToolkitOptions,
} from "@aws-cdk/toolkit-lib";
import {
  DeleteStackCommand,
  DescribeStacksCommand,
} from "@aws-sdk/client-cloudformation";
import { App } from "aws-cdk-lib";
import { CloudAssembly } from "aws-cdk-lib/cx-api";
import type {
  BuildOpenCodeBazookAppInput,
  ResolvedConfig,
} from "@opencode-bazook/infra";
import type {
  DeploymentEventLevel,
  DeploymentOutputs,
} from "@opencode-bazook/contracts";
import {
  CdkToolkitError,
  createCdkToolkitAdapter,
  createToolkitIoHost,
  createToolkitOptions,
  fetchStackOutputs,
  mapIoLevel,
  type CdkToolkitDeploymentInput,
  type CloudFormationClientLike,
  type OpenCodeBazookAppBuilder,
  type ToolkitClient,
} from "../src/deployments/cdk-toolkit.ts";
import {
  createCredentialsProvider,
  type AwsClientConfig,
} from "../src/aws/client.ts";
import {
  TEST_BUCKET_NAME,
  TEST_DEPLOYMENT_ID,
  TEST_SECRETS_PARAMETER_NAME,
  TEST_STACK_ID,
} from "./helpers/deployment.ts";

const outputs: DeploymentOutputs = {
  PublicIp: "203.0.113.10",
  BucketName: TEST_BUCKET_NAME,
  Hostname: "opencode.example.com",
  InstanceName: "opencode-bazook",
  OpenCodeUrl: "https://opencode.example.com",
};

const outputList: ReadonlyArray<{
  readonly OutputKey: string;
  readonly OutputValue: string;
}> = [
  { OutputKey: "PublicIp", OutputValue: outputs.PublicIp },
  { OutputKey: "BucketName", OutputValue: outputs.BucketName },
  { OutputKey: "Hostname", OutputValue: outputs.Hostname },
  { OutputKey: "InstanceName", OutputValue: outputs.InstanceName },
  { OutputKey: "OpenCodeUrl", OutputValue: outputs.OpenCodeUrl },
];

const config: ResolvedConfig = {
  deploymentId: TEST_DEPLOYMENT_ID,
  hostname: "opencode.example.com",
  instanceName: "opencode-bazook",
  instanceType: "t3.medium",
  subnetId: undefined,
  opencodeVersion: "2.6.4",
  region: "us-east-1",
  dns: { mode: "manual" },
  tlsMode: "auto",
  recordName: "opencode.example.com",
  bucketName: TEST_BUCKET_NAME,
  secretsParameterName: TEST_SECRETS_PARAMETER_NAME,
  backupRetentionDays: 30,
  exposure: "caddy",
  tailscale: undefined,
};

const required = <T>(value: T | undefined, label: string): T => {
  if (value === undefined) {
    throw new Error("missing " + label);
  }
  return value;
};

const trackedInput = (overrides: Partial<CdkToolkitDeploymentInput> = {}) => {
  const phases: string[] = [];
  const events: Array<{ level: DeploymentEventLevel; message: string }> = [];
  const input: CdkToolkitDeploymentInput = {
    identity: { id: TEST_DEPLOYMENT_ID, stackId: TEST_STACK_ID },
    account: "123456789012",
    region: "us-east-1",
    profile: "dev",
    config,
    context: { deploymentId: TEST_DEPLOYMENT_ID, instanceName: "bazook" },
    onPhase: (phase) =>
      Effect.sync(() => {
        phases.push(phase);
      }),
    onEvent: (level, message) =>
      Effect.sync(() => {
        events.push({ level, message });
      }),
    ...overrides,
  };
  return { input, phases, events };
};

interface FakeToolkitState {
  deployed: number;
  disposed: number;
  bootstrapCalls: Array<{
    readonly environments: BootstrapEnvironments;
    readonly options: BootstrapOptions | undefined;
  }>;
  callOrder: string[];
  builderProps: FromAssemblyBuilderOptions | undefined;
  synthOptions: SynthOptions | undefined;
  deployOptions: DeployOptions | undefined;
  toolkitOptions: ToolkitOptions | undefined;
  requestResponseResult: boolean | undefined;
}

const makeFakeToolkit = (
  options: {
    readonly onBootstrap?: () => Promise<void>;
    readonly onSynth?: (
      toolkitOptions: ToolkitOptions | undefined,
    ) => Promise<void>;
    readonly onDeploy?: () => Promise<void>;
  } = {},
) => {
  const state: FakeToolkitState = {
    deployed: 0,
    disposed: 0,
    bootstrapCalls: [],
    callOrder: [],
    builderProps: undefined,
    synthOptions: undefined,
    deployOptions: undefined,
    toolkitOptions: undefined,
    requestResponseResult: undefined,
  };
  const source: ICloudAssemblySource = {
    produce: () => Promise.reject(new Error("not used")),
  };
  const toolkit: ToolkitClient = {
    bootstrap: async (environments, bootstrapOptions) => {
      state.callOrder.push("bootstrap");
      state.bootstrapCalls.push({
        environments,
        options: bootstrapOptions,
      });
      if (options.onBootstrap !== undefined) {
        await options.onBootstrap();
      }
      return { environments: [], duration: 0 };
    },
    fromAssemblyBuilder: async (builder, props) => {
      state.callOrder.push("fromAssemblyBuilder");
      state.builderProps = props;
      const builderProps: AssemblyBuilderProps = {
        outdir: "/fake/outdir",
        context: { fromToolkit: "inherited" },
        env: { CDK_DEFAULT_ACCOUNT: "123456789012" },
      };
      await builder(builderProps);
      return source;
    },
    synth: async (_cx, synthOptions) => {
      state.callOrder.push("synth");
      state.synthOptions = synthOptions;
      if (options.onSynth !== undefined) {
        await options.onSynth(state.toolkitOptions);
      }
      return new CachedCloudAssembly({
        get cloudAssembly(): never {
          throw new Error("cloudAssembly is not used in tests");
        },
        dispose: async () => {
          state.disposed += 1;
        },
        [Symbol.asyncDispose]: async () => {
          state.disposed += 1;
        },
      } satisfies IReadableCloudAssembly);
    },
    deploy: async (_cx, deployOptions) => {
      state.callOrder.push("deploy");
      state.deployed += 1;
      state.deployOptions = deployOptions;
      if (options.onDeploy !== undefined) {
        await options.onDeploy();
      }
    },
  };
  return { toolkit, state };
};

const createFakeBaseCredentials = (
  calls: Array<{ readonly profile?: string } | undefined>,
) => ({
  awsCliCompatible: (options?: { readonly profile?: string }) => {
    calls.push(options);
    return BaseCredentials.none();
  },
});

const emptyAssemblyDir = fileURLToPath(
  new URL("./fixtures/empty-cloud-assembly", import.meta.url),
);

class FakeApp extends App {
  constructor() {
    super({ autoSynth: false });
  }

  override synth(): CloudAssembly {
    return new CloudAssembly(emptyAssemblyDir);
  }
}

const fakeBuildApp =
  (
    onBuild: (input: BuildOpenCodeBazookAppInput) => void = () => {},
  ): OpenCodeBazookAppBuilder =>
  async (input) => {
    onBuild(input);
    return {
      app: new FakeApp(),
      get stack(): never {
        throw new Error("stack is not used by the CDK toolkit adapter");
      },
    };
  };

const fakeEc2Client = () => ({ send: async () => ({}) });

const fakeCloudFormation = (
  onCommand?: (command: {
    readonly input: { readonly StackName?: string };
  }) => void,
  outputOverride: ReadonlyArray<{
    readonly OutputKey: string;
    readonly OutputValue: string;
  }> = outputList,
): CloudFormationClientLike => ({
  send: async (command) => {
    onCommand?.(command);
    return { Stacks: [{ Outputs: outputOverride }] };
  },
});

describe("CDK toolkit adapter", () => {
  it.effect(
    "wires profile credentials, region, context, assets, phases, events, and outputs",
    () =>
      Effect.gen(function* () {
        const credentialCalls: Array<
          { readonly profile?: string } | undefined
        > = [];
        const { toolkit, state } = makeFakeToolkit({
          onSynth: async (toolkitOptions) => {
            if (toolkitOptions?.ioHost === undefined) return;
            const warning: IoMessage<unknown> = {
              time: new Date("2026-01-01T00:00:00.000Z"),
              level: "warn",
              action: "synth",
              message: "toolkit warning",
              data: {},
            };
            await toolkitOptions.ioHost.notify(warning);
            const request: IoRequest<unknown, boolean> = {
              time: new Date("2026-01-01T00:00:00.000Z"),
              level: "info",
              action: "deploy",
              code: "CDK_TOOLKIT_I5060",
              message: "confirm deploy",
              data: {},
              defaultResponse: true,
            };
            state.requestResponseResult =
              await toolkitOptions.ioHost.requestResponse(request);
          },
        });
        let capturedBuild: BuildOpenCodeBazookAppInput | undefined;
        let capturedEc2: AwsClientConfig | undefined;
        let capturedEc2Client:
          | BuildOpenCodeBazookAppInput["ec2Client"]
          | undefined;
        let capturedCfnConfig: AwsClientConfig | undefined;
        let capturedToolkitOptions: ToolkitOptions | undefined;
        const cloudFormationCommands: Array<{
          readonly input: { readonly StackName?: string };
        }> = [];

        const adapter = createCdkToolkitAdapter({
          baseCredentials: createFakeBaseCredentials(credentialCalls),
          createToolkit: (options) => {
            capturedToolkitOptions = options;
            state.toolkitOptions = options;
            return toolkit;
          },
          buildApp: fakeBuildApp((input) => {
            capturedBuild = input;
          }),
          createEc2Client: (clientConfig) => {
            capturedEc2 = clientConfig;
            const client = fakeEc2Client();
            capturedEc2Client = client;
            return client;
          },
          createCloudFormationClient: (clientConfig) => {
            capturedCfnConfig = clientConfig;
            return fakeCloudFormation((command) => {
              cloudFormationCommands.push(command);
            });
          },
          resolveAssetsDir: () => "/packaged/infra/assets",
        });

        const { input, phases, events } = trackedInput();
        const result = yield* adapter.deploy(input);

        assert.deepStrictEqual(result, outputs);
        assert.deepStrictEqual(phases, [
          "synthesizing",
          "deploying",
          "finalizing",
        ]);
        assert.deepStrictEqual(credentialCalls, [{ profile: "dev" }]);
        const toolkitOptions = required(
          capturedToolkitOptions,
          "toolkit options",
        );
        assert.isDefined(toolkitOptions.sdkConfig?.baseCredentials);
        assert.strictEqual(toolkitOptions.color, false);
        assert.strictEqual(toolkitOptions.emojis, false);
        const builderProps = required(state.builderProps, "builder props");
        assert.strictEqual(builderProps.clobberEnv, false);
        assert.strictEqual(builderProps.resolveDefaultEnvironment, false);
        assert.deepStrictEqual(state.synthOptions, {
          stacks: {
            strategy: StackSelectionStrategy.PATTERN_MUST_MATCH,
            patterns: [TEST_STACK_ID],
          },
          validateStacks: true,
        });
        assert.deepStrictEqual(state.deployOptions, {
          stacks: {
            strategy: StackSelectionStrategy.PATTERN_MUST_MATCH,
            patterns: [TEST_STACK_ID],
          },
          rollback: true,
        });
        assert.strictEqual(state.requestResponseResult, true);
        assert.isTrue(
          events.some(
            (event) =>
              event.level === "warn" && event.message === "toolkit warning",
          ),
        );
        assert.isTrue(
          events.some(
            (event) =>
              event.level === "info" && event.message === "confirm deploy",
          ),
        );
        assert.deepStrictEqual(capturedEc2, {
          region: "us-east-1",
          profile: "dev",
        });
        assert.deepStrictEqual(capturedCfnConfig, {
          region: "us-east-1",
          profile: "dev",
        });
        assert.strictEqual(state.deployed, 1);
        assert.strictEqual(state.disposed, 1);
        assert.strictEqual(state.bootstrapCalls.length, 0);
        assert.deepStrictEqual(state.callOrder, [
          "fromAssemblyBuilder",
          "synth",
          "deploy",
        ]);
        const build = required(capturedBuild, "build input");
        assert.strictEqual(build.ec2Client, capturedEc2Client);
        assert.deepStrictEqual(build.environment, {
          account: "123456789012",
          region: "us-east-1",
        });
        assert.deepStrictEqual(build.context, {
          fromToolkit: "inherited",
          deploymentId: TEST_DEPLOYMENT_ID,
          instanceName: "bazook",
        });
        const buildConfig = required(build.config, "build config");
        assert.strictEqual(buildConfig.deploymentId, TEST_DEPLOYMENT_ID);
        assert.strictEqual(buildConfig.bucketName, outputs.BucketName);
        assert.strictEqual(
          buildConfig.secretsParameterName,
          TEST_SECRETS_PARAMETER_NAME,
        );
        assert.strictEqual(build.assetsDir, "/packaged/infra/assets");
        assert.strictEqual(build.outdir, "/fake/outdir");
        assert.deepStrictEqual(
          cloudFormationCommands.map((command) => command.input.StackName),
          ["CDKToolkit", TEST_STACK_ID],
        );
      }),
  );

  it.effect(
    "auto-bootstraps a missing CDKToolkit stack then synthesizes and deploys",
    () =>
      Effect.gen(function* () {
        const bootstrapEnvCalls: Array<{
          readonly account: string;
          readonly region: string;
        }> = [];
        const { toolkit, state } = makeFakeToolkit();
        let built = 0;
        const adapter = createCdkToolkitAdapter({
          baseCredentials: createFakeBaseCredentials([]),
          createToolkit: () => toolkit,
          buildApp: fakeBuildApp(() => {
            built += 1;
          }),
          createEc2Client: () => fakeEc2Client(),
          createBootstrapEnvironments: (account, region) => {
            bootstrapEnvCalls.push({ account, region });
            return BootstrapEnvironments.fromList([
              "aws://" + account + "/" + region,
            ]);
          },
          createCloudFormationClient: () => ({
            send: async (command) => {
              if (command.input.StackName === "CDKToolkit") {
                const missing = new Error(
                  "Stack with id CDKToolkit does not exist",
                );
                missing.name = "ValidationError";
                throw missing;
              }
              return { Stacks: [{ Outputs: outputList }] };
            },
          }),
          resolveAssetsDir: () => "/assets",
        });
        const { input, phases } = trackedInput();
        const result = yield* adapter.deploy(input);
        assert.deepStrictEqual(result, outputs);
        assert.deepStrictEqual(phases, [
          "bootstrapping",
          "synthesizing",
          "deploying",
          "finalizing",
        ]);
        assert.deepStrictEqual(bootstrapEnvCalls, [
          { account: "123456789012", region: "us-east-1" },
        ]);
        assert.strictEqual(state.bootstrapCalls.length, 1);
        const bootstrapCall = required(
          state.bootstrapCalls[0],
          "bootstrap call",
        );
        assert.isDefined(bootstrapCall.environments);
        assert.isUndefined(bootstrapCall.options);
        assert.deepStrictEqual(state.callOrder, [
          "bootstrap",
          "fromAssemblyBuilder",
          "synth",
          "deploy",
        ]);
        assert.strictEqual(built, 1);
      }),
  );

  it.effect(
    "auto-bootstraps when DescribeStacks returns an empty stack list",
    () =>
      Effect.gen(function* () {
        const { toolkit, state } = makeFakeToolkit();
        const adapter = createCdkToolkitAdapter({
          baseCredentials: createFakeBaseCredentials([]),
          createToolkit: () => toolkit,
          buildApp: fakeBuildApp(),
          createEc2Client: () => fakeEc2Client(),
          createCloudFormationClient: () => ({
            send: async (command) =>
              command.input.StackName === "CDKToolkit"
                ? { Stacks: [] }
                : { Stacks: [{ Outputs: outputList }] },
          }),
          resolveAssetsDir: () => "/assets",
        });
        const { input, phases } = trackedInput();
        const result = yield* adapter.deploy(input);
        assert.deepStrictEqual(result, outputs);
        assert.deepStrictEqual(phases, [
          "bootstrapping",
          "synthesizing",
          "deploying",
          "finalizing",
        ]);
        assert.strictEqual(state.bootstrapCalls.length, 1);
        assert.deepStrictEqual(state.callOrder, [
          "bootstrap",
          "fromAssemblyBuilder",
          "synth",
          "deploy",
        ]);
      }),
  );

  it.effect(
    "fails in the bootstrapping phase when checking CDKToolkit is denied",
    () =>
      Effect.gen(function* () {
        const { toolkit, state } = makeFakeToolkit();
        let built = 0;
        const adapter = createCdkToolkitAdapter({
          baseCredentials: createFakeBaseCredentials([]),
          createToolkit: () => toolkit,
          buildApp: fakeBuildApp(() => {
            built += 1;
          }),
          createEc2Client: () => fakeEc2Client(),
          createCloudFormationClient: () => ({
            send: async () => {
              const denied = new Error(
                "User is not authorized to perform: cloudformation:DescribeStacks",
              );
              denied.name = "AccessDeniedException";
              throw denied;
            },
          }),
          resolveAssetsDir: () => "/assets",
        });
        const { input, phases } = trackedInput();
        const error = yield* adapter.deploy(input).pipe(Effect.flip);
        assert.instanceOf(error, CdkToolkitError);
        assert.strictEqual(error.kind, "bootstrap");
        assert.include(error.message, "Unable to check CDK bootstrap stack");
        assert.include(error.message, "cloudformation:DescribeStacks");
        assert.deepStrictEqual(phases, ["bootstrapping"]);
        assert.strictEqual(state.bootstrapCalls.length, 0);
        assert.strictEqual(state.deployed, 0);
        assert.strictEqual(state.disposed, 0);
        assert.deepStrictEqual(state.callOrder, []);
        assert.strictEqual(built, 0);
      }),
  );

  it.effect(
    "fails in the bootstrapping phase when Toolkit bootstrap fails",
    () =>
      Effect.gen(function* () {
        const { toolkit, state } = makeFakeToolkit({
          onBootstrap: async () => {
            throw new Error("bootstrap denied");
          },
        });
        let built = 0;
        const adapter = createCdkToolkitAdapter({
          baseCredentials: createFakeBaseCredentials([]),
          createToolkit: () => toolkit,
          buildApp: fakeBuildApp(() => {
            built += 1;
          }),
          createEc2Client: () => fakeEc2Client(),
          createCloudFormationClient: () => ({
            send: async (command) => {
              if (command.input.StackName === "CDKToolkit") {
                const missing = new Error(
                  "Stack with id CDKToolkit does not exist",
                );
                missing.name = "ValidationError";
                throw missing;
              }
              return { Stacks: [{ Outputs: outputList }] };
            },
          }),
          resolveAssetsDir: () => "/assets",
        });
        const { input, phases } = trackedInput();
        const error = yield* adapter.deploy(input).pipe(Effect.flip);
        assert.instanceOf(error, CdkToolkitError);
        assert.strictEqual(error.kind, "bootstrap");
        assert.include(error.message, "CDK bootstrap failed");
        assert.include(error.message, "bootstrap denied");
        assert.deepStrictEqual(phases, ["bootstrapping"]);
        assert.strictEqual(state.bootstrapCalls.length, 1);
        assert.strictEqual(state.deployed, 0);
        assert.strictEqual(state.disposed, 0);
        assert.deepStrictEqual(state.callOrder, ["bootstrap"]);
        assert.strictEqual(built, 0);
      }),
  );

  it.effect(
    "uses default AWS CLI-compatible credentials for the default chain",
    () =>
      Effect.gen(function* () {
        const credentialCalls: Array<
          { readonly profile?: string } | undefined
        > = [];
        const adapter = createCdkToolkitAdapter({
          baseCredentials: createFakeBaseCredentials(credentialCalls),
          createToolkit: () => makeFakeToolkit().toolkit,
          buildApp: fakeBuildApp(),
          createEc2Client: () => fakeEc2Client(),
          createCloudFormationClient: () => fakeCloudFormation(),
          resolveAssetsDir: () => "/assets",
        });
        const { input } = trackedInput();
        yield* adapter.deploy({
          ...input,
          profile: null,
        });
        assert.deepStrictEqual(credentialCalls, [undefined]);
      }),
  );

  it.effect("wraps synth failures with a synth kind and the last phase", () =>
    Effect.gen(function* () {
      const adapter = createCdkToolkitAdapter({
        baseCredentials: createFakeBaseCredentials([]),
        createToolkit: () =>
          makeFakeToolkit({
            onSynth: async () => {
              throw new Error("bad template");
            },
          }).toolkit,
        buildApp: fakeBuildApp(),
        createEc2Client: () => fakeEc2Client(),
        createCloudFormationClient: () => fakeCloudFormation(),
        resolveAssetsDir: () => "/assets",
      });
      const { input, phases } = trackedInput();
      const error = yield* adapter.deploy(input).pipe(Effect.flip);
      assert.instanceOf(error, CdkToolkitError);
      assert.strictEqual(error.kind, "synth");
      assert.include(error.message, "Synthesis failed: bad template");
      assert.deepStrictEqual(phases, ["synthesizing"]);
    }),
  );

  it.effect(
    "wraps deploy failures, disposes the assembly, and skips outputs",
    () =>
      Effect.gen(function* () {
        const { toolkit, state } = makeFakeToolkit({
          onDeploy: async () => {
            throw new Error("rollback trigger");
          },
        });
        const cfnStacks: Array<string | undefined> = [];
        const adapter = createCdkToolkitAdapter({
          baseCredentials: createFakeBaseCredentials([]),
          createToolkit: () => toolkit,
          buildApp: fakeBuildApp(),
          createEc2Client: () => fakeEc2Client(),
          createCloudFormationClient: () => ({
            send: async (command) => {
              cfnStacks.push(command.input.StackName);
              return { Stacks: [{ Outputs: outputList }] };
            },
          }),
          resolveAssetsDir: () => "/assets",
        });
        const { input, phases } = trackedInput();
        const error = yield* adapter.deploy(input).pipe(Effect.flip);
        assert.instanceOf(error, CdkToolkitError);
        assert.strictEqual(error.kind, "deploy");
        assert.include(error.message, "Deployment failed: rollback trigger");
        assert.deepStrictEqual(phases, ["synthesizing", "deploying"]);
        assert.strictEqual(state.disposed, 1);
        assert.deepStrictEqual(cfnStacks, ["CDKToolkit"]);
      }),
  );

  it.effect(
    "surfaces a CloudFormation creation failure during deploying with rollback enabled",
    () =>
      Effect.gen(function* () {
        const { toolkit, state } = makeFakeToolkit({
          onDeploy: async () => {
            throw new Error(
              "Stack create failed: Instance CREATE_FAILED ResourceSignal timed out",
            );
          },
        });
        const cfnStacks: Array<string | undefined> = [];
        const adapter = createCdkToolkitAdapter({
          baseCredentials: createFakeBaseCredentials([]),
          createToolkit: () => toolkit,
          buildApp: fakeBuildApp(),
          createEc2Client: () => fakeEc2Client(),
          createCloudFormationClient: () =>
            fakeCloudFormation((command) => {
              cfnStacks.push(command.input.StackName);
            }),
          resolveAssetsDir: () => "/assets",
        });
        const { input, phases } = trackedInput();
        const error = yield* adapter.deploy(input).pipe(Effect.flip);
        assert.instanceOf(error, CdkToolkitError);
        assert.strictEqual(error.kind, "deploy");
        assert.include(error.message, "Deployment failed:");
        assert.include(error.message, "ResourceSignal timed out");
        assert.deepStrictEqual(phases, ["synthesizing", "deploying"]);
        assert.strictEqual(state.deployOptions?.rollback, true);
        assert.strictEqual(state.disposed, 1);
        assert.deepStrictEqual(cfnStacks, ["CDKToolkit"]);
      }),
  );

  it.effect(
    "fails with an outputs-unavailable error when output retrieval fails",
    () =>
      Effect.gen(function* () {
        const { toolkit, state } = makeFakeToolkit();
        const adapter = createCdkToolkitAdapter({
          baseCredentials: createFakeBaseCredentials([]),
          createToolkit: () => toolkit,
          buildApp: fakeBuildApp(),
          createEc2Client: () => fakeEc2Client(),
          createCloudFormationClient: () => ({
            send: async () => ({
              Stacks: [
                {
                  Outputs: outputList.filter(
                    (output) => output.OutputKey !== "OpenCodeUrl",
                  ),
                },
              ],
            }),
          }),
          resolveAssetsDir: () => "/assets",
        });
        const { input, phases } = trackedInput();
        const error = yield* adapter.deploy(input).pipe(Effect.flip);
        assert.instanceOf(error, CdkToolkitError);
        assert.strictEqual(error.kind, "outputs");
        assert.include(error.message, "may have deployed successfully");
        assert.include(error.message, "outputs are unavailable");
        assert.include(error.message, "OpenCodeUrl");
        assert.deepStrictEqual(phases, [
          "synthesizing",
          "deploying",
          "finalizing",
        ]);
        assert.strictEqual(state.disposed, 1);
      }),
  );

  it.effect(
    "deletes the deployment stack with target region and profile and waits until it is gone",
    () => {
      const configs: AwsClientConfig[] = [];
      const commands: Array<DeleteStackCommand | DescribeStacksCommand> = [];
      const adapter = createCdkToolkitAdapter({
        createCloudFormationClient: (clientConfig) => {
          configs.push(clientConfig);
          return {
            send: async (command) => {
              commands.push(command);
              if (command instanceof DeleteStackCommand) {
                return {};
              }
              return { Stacks: [] };
            },
          };
        },
        deletePollIntervalMs: 0,
      });
      return Effect.gen(function* () {
        yield* adapter.delete({
          identity: { id: TEST_DEPLOYMENT_ID, stackId: TEST_STACK_ID },
          account: "123456789012",
          region: "us-west-2",
          profile: "ops",
        });
        assert.deepStrictEqual(configs, [
          { region: "us-west-2", profile: "ops" },
        ]);
        const deleteCommand = commands[0];
        assert.instanceOf(deleteCommand, DeleteStackCommand);
        if (!(deleteCommand instanceof DeleteStackCommand)) {
          throw new Error("expected DeleteStackCommand");
        }
        assert.strictEqual(deleteCommand.input.StackName, TEST_STACK_ID);
        const describeCommand = commands[1];
        assert.instanceOf(describeCommand, DescribeStacksCommand);
        if (!(describeCommand instanceof DescribeStacksCommand)) {
          throw new Error("expected DescribeStacksCommand");
        }
        assert.strictEqual(describeCommand.input.StackName, TEST_STACK_ID);
        assert.strictEqual(commands.length, 2);
      });
    },
  );

  it.effect("treats a missing stack as successful deletion", () => {
    const commands: Array<DeleteStackCommand | DescribeStacksCommand> = [];
    const adapter = createCdkToolkitAdapter({
      createCloudFormationClient: () => ({
        send: async (command) => {
          commands.push(command);
          if (command instanceof DeleteStackCommand) {
            const error = new Error(
              "Stack with id " + TEST_STACK_ID + " does not exist",
            );
            error.name = "ValidationError";
            throw error;
          }
          return { Stacks: [] };
        },
      }),
    });
    return Effect.gen(function* () {
      yield* adapter.delete({
        identity: { id: TEST_DEPLOYMENT_ID, stackId: TEST_STACK_ID },
        account: "123456789012",
        region: "us-east-1",
        profile: null,
      });
      assert.strictEqual(commands.length, 1);
      assert.instanceOf(commands[0], DeleteStackCommand);
    });
  });

  it.effect("treats a missing stack during deletion polling as success", () => {
    const commands: Array<DeleteStackCommand | DescribeStacksCommand> = [];
    let describeCalls = 0;
    const adapter = createCdkToolkitAdapter({
      createCloudFormationClient: () => ({
        send: async (command) => {
          commands.push(command);
          if (command instanceof DeleteStackCommand) {
            return {};
          }
          describeCalls += 1;
          if (describeCalls === 1) {
            return { Stacks: [{ StackStatus: "DELETE_IN_PROGRESS" }] };
          }
          const error = new Error(
            "Stack with id " + TEST_STACK_ID + " does not exist",
          );
          error.name = "ValidationError";
          throw error;
        },
      }),
      deletePollIntervalMs: 0,
    });
    return Effect.gen(function* () {
      yield* adapter.delete({
        identity: { id: TEST_DEPLOYMENT_ID, stackId: TEST_STACK_ID },
        account: "123456789012",
        region: "us-east-1",
        profile: null,
      });
      assert.strictEqual(commands.length, 3);
      assert.strictEqual(describeCalls, 2);
    });
  });

  it.effect(
    "reports CloudFormation deletion failures with typed delete kind",
    () => {
      const adapter = createCdkToolkitAdapter({
        createCloudFormationClient: () => ({
          send: async (command) => {
            if (command instanceof DeleteStackCommand) {
              return {};
            }
            return { Stacks: [{ StackStatus: "DELETE_FAILED" }] };
          },
        }),
      });
      return Effect.gen(function* () {
        const error = yield* Effect.flip(
          adapter.delete({
            identity: { id: TEST_DEPLOYMENT_ID, stackId: TEST_STACK_ID },
            account: "123456789012",
            region: "us-east-1",
            profile: null,
          }),
        );
        assert.instanceOf(error, CdkToolkitError);
        assert.strictEqual(error.kind, "delete");
        assert.include(error.message, "DELETE_FAILED");
      });
    },
  );

  it("maps IoHost notifications and auto-responds with default responses", async () => {
    const events: Array<{ level: DeploymentEventLevel; message: string }> = [];
    const ioHost = createToolkitIoHost((level, message) =>
      Effect.sync(() => {
        events.push({ level, message });
      }),
    );
    const errorMessage: IoMessage<unknown> = {
      time: new Date(),
      level: "error",
      action: "synth",
      message: "boom",
      data: {},
    };
    const debugMessage: IoMessage<unknown> = {
      time: new Date(),
      level: "debug",
      action: "synth",
      message: "debug detail",
      data: {},
    };
    await ioHost.notify(errorMessage);
    await ioHost.notify(debugMessage);
    const confirmRequest: IoRequest<unknown, boolean> = {
      time: new Date(),
      level: "info",
      action: "deploy",
      code: "CDK_TOOLKIT_I5060",
      message: "approve?",
      data: {},
      defaultResponse: true,
    };
    const confirmed = await ioHost.requestResponse(confirmRequest);
    assert.strictEqual(confirmed, true);
    assert.deepStrictEqual(events, [
      { level: "error", message: "boom" },
      { level: "info", message: "debug detail" },
      { level: "info", message: "approve?" },
    ]);
    assert.strictEqual(mapIoLevel("warn"), "warn");
    assert.strictEqual(mapIoLevel("result"), "info");
    assert.strictEqual(mapIoLevel("trace"), "info");
  });

  it("builds toolkit options with explicit or default credentials", () => {
    const calls: Array<{ readonly profile?: string } | undefined> = [];
    const baseCredentials = createFakeBaseCredentials(calls);
    const ioHost = createToolkitIoHost(() => Effect.void);
    createToolkitOptions({ profile: "dev", ioHost, baseCredentials });
    createToolkitOptions({ profile: null, ioHost, baseCredentials });
    assert.deepStrictEqual(calls, [{ profile: "dev" }, undefined]);
  });

  describe("AWS CLI-compatible credentials", () => {
    const EnvKeys = [
      "AWS_PROFILE",
      "AWS_DEFAULT_PROFILE",
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
      "AWS_SESSION_TOKEN",
      "AWS_CONFIG_FILE",
      "AWS_SHARED_CREDENTIALS_FILE",
      "AWS_EC2_METADATA_DISABLED",
      "AWS_REGION",
      "AWS_DEFAULT_REGION",
      "HOME",
    ] as const;

    const credentialsFile = [
      "[default]",
      "aws_access_key_id = DEFAULTKEY",
      "aws_secret_access_key = default-secret",
      "[envprofile]",
      "aws_access_key_id = ENVPROFILEKEY",
      "aws_secret_access_key = env-profile-secret",
      "[defaultprofile]",
      "aws_access_key_id = DEFAULTPROFILEKEY",
      "aws_secret_access_key = default-profile-secret",
      "[explicit]",
      "aws_access_key_id = EXPLICITKEY",
      "aws_secret_access_key = explicit-secret",
      "",
    ].join("\n");

    const withAwsFixture = <A, E>(
      env: Readonly<Record<string, string | undefined>>,
      run: () => Effect.Effect<A, E>,
    ) =>
      Effect.acquireUseRelease(
        Effect.tryPromise({
          try: async () => {
            const dir = await mkdtemp(join(tmpdir(), "cdk-toolkit-aws-"));
            const config = join(dir, "config");
            const credentials = join(dir, "credentials");
            await writeFile(config, "", "utf8");
            await writeFile(credentials, credentialsFile, "utf8");
            const previous = new Map(
              EnvKeys.map((key) => [key, process.env[key]] as const),
            );
            for (const key of EnvKeys) delete process.env[key];
            process.env.AWS_CONFIG_FILE = config;
            process.env.AWS_SHARED_CREDENTIALS_FILE = credentials;
            process.env.AWS_EC2_METADATA_DISABLED = "true";
            process.env.HOME = dir;
            for (const [key, value] of Object.entries(env)) {
              if (value === undefined) delete process.env[key];
              else process.env[key] = value;
            }
            return { dir, previous };
          },
          catch: (error) => error,
        }),
        () =>
          Effect.gen(function* () {
            return yield* run();
          }),
        ({ dir, previous }) =>
          Effect.sync(() => {
            for (const [key, value] of previous) {
              if (value === undefined) delete process.env[key];
              else process.env[key] = value;
            }
          }).pipe(
            Effect.ensuring(
              Effect.promise(() => rm(dir, { recursive: true, force: true })),
            ),
          ),
      );

    const resolvedAccessKey = (profile: string | null) =>
      Effect.tryPromise({
        try: async () => {
          const credentials = await createCredentialsProvider(profile)();
          return credentials.accessKeyId;
        },
        catch: (error) => error,
      });

    it.live(
      "uses explicit profile credentials over environment static keys and AWS_PROFILE",
      () =>
        withAwsFixture(
          {
            AWS_ACCESS_KEY_ID: "STATICKEY",
            AWS_SECRET_ACCESS_KEY: "static-secret",
            AWS_PROFILE: "envprofile",
            AWS_DEFAULT_PROFILE: "defaultprofile",
          },
          () =>
            Effect.gen(function* () {
              assert.strictEqual(
                yield* resolvedAccessKey("explicit"),
                "EXPLICITKEY",
              );
            }),
        ),
    );

    it.live(
      "prefers environment static keys over AWS_PROFILE in the default chain",
      () =>
        withAwsFixture(
          {
            AWS_ACCESS_KEY_ID: "STATICKEY",
            AWS_SECRET_ACCESS_KEY: "static-secret",
            AWS_PROFILE: "envprofile",
          },
          () =>
            Effect.gen(function* () {
              assert.strictEqual(yield* resolvedAccessKey(null), "STATICKEY");
            }),
        ),
    );

    it.live("honors AWS_DEFAULT_PROFILE when AWS_PROFILE is unset", () =>
      withAwsFixture({ AWS_DEFAULT_PROFILE: "defaultprofile" }, () =>
        Effect.gen(function* () {
          assert.strictEqual(
            yield* resolvedAccessKey(null),
            "DEFAULTPROFILEKEY",
          );
        }),
      ),
    );

    it.live(
      "prefers AWS_PROFILE over AWS_DEFAULT_PROFILE in the default chain",
      () =>
        withAwsFixture(
          {
            AWS_PROFILE: "envprofile",
            AWS_DEFAULT_PROFILE: "defaultprofile",
          },
          () =>
            Effect.gen(function* () {
              assert.strictEqual(
                yield* resolvedAccessKey(null),
                "ENVPROFILEKEY",
              );
            }),
        ),
    );
  });

  it("fetches the five required outputs and rejects incomplete responses", async () => {
    const client = fakeCloudFormation();
    assert.deepStrictEqual(
      await fetchStackOutputs(client, TEST_STACK_ID),
      outputs,
    );
    const incomplete = fakeCloudFormation(undefined, outputList.slice(0, 2));
    let error: unknown;
    try {
      await fetchStackOutputs(incomplete, TEST_STACK_ID);
    } catch (caught) {
      error = caught;
    }
    assert.instanceOf(error, Error);
    if (error instanceof Error) {
      assert.include(
        error.message,
        "missing stack outputs: Hostname, InstanceName, OpenCodeUrl",
      );
    }
  });

  it("accepts an empty PublicIp output from a NAT deployment", async () => {
    const natOutputs: DeploymentOutputs = {
      PublicIp: "",
      BucketName: outputs.BucketName,
      Hostname: "box.tail1234.ts.net",
      InstanceName: outputs.InstanceName,
      OpenCodeUrl: "https://box.tail1234.ts.net",
    };
    const client = fakeCloudFormation(undefined, [
      { OutputKey: "PublicIp", OutputValue: "" },
      { OutputKey: "BucketName", OutputValue: natOutputs.BucketName },
      { OutputKey: "Hostname", OutputValue: natOutputs.Hostname },
      { OutputKey: "InstanceName", OutputValue: natOutputs.InstanceName },
      { OutputKey: "OpenCodeUrl", OutputValue: natOutputs.OpenCodeUrl },
    ]);
    assert.deepStrictEqual(
      await fetchStackOutputs(client, TEST_STACK_ID),
      natOutputs,
    );
  });

  it("rejects a missing CloudFormation stack when fetching outputs", async () => {
    const client: CloudFormationClientLike = {
      send: async () => ({ Stacks: [] }),
    };
    let error: unknown;
    try {
      await fetchStackOutputs(client, TEST_STACK_ID);
    } catch (caught) {
      error = caught;
    }
    assert.instanceOf(error, Error);
    if (error instanceof Error) {
      assert.include(
        error.message,
        'Stack "' + TEST_STACK_ID + '" was not found',
      );
    }
  });
});
