import { assert } from "@effect/vitest";
import { Context, Effect, Layer, PubSub, Schema } from "effect";
import {
  DeploymentRequest,
  type AwsIdentity,
  type DeploymentOutputs,
  type DeploymentSnapshot,
} from "@opencode-bazook/contracts";
import {
  CdkToolkit,
  type CdkToolkitAdapter,
} from "../../src/deployments/cdk-toolkit.ts";
import {
  DeploymentService,
  makeDeploymentServiceLive,
  type DeploymentServiceOptions,
  type DeploymentServiceService,
} from "../../src/deployments/service.ts";
import type { DeploymentNotFound } from "../../src/deployments/errors.ts";
import {
  SsmSecrets,
  type SsmSecretsAdapter,
} from "../../src/deployments/ssm.ts";

export const UnusedDeploymentService: DeploymentServiceService = {
  create: () =>
    Effect.die(new Error("DeploymentService.create is not used in this test")),
  delete: () =>
    Effect.die(new Error("DeploymentService.delete is not used in this test")),
  get: () =>
    Effect.die(new Error("DeploymentService.get is not used in this test")),
  list: () => Effect.succeed([]),
  revealPassword: () =>
    Effect.die(
      new Error("DeploymentService.revealPassword is not used in this test"),
    ),
};

export type TestCdkToolkitAdapter = Pick<CdkToolkitAdapter, "deploy"> &
  Partial<Pick<CdkToolkitAdapter, "delete">>;

export const completeCdkToolkitAdapter = (
  adapter: TestCdkToolkitAdapter,
): CdkToolkitAdapter => ({
  deploy: adapter.deploy,
  delete:
    adapter.delete ??
    (() => Effect.die(new Error("CdkToolkit.delete is not used in this test"))),
});

export const TEST_DEPLOYMENT_ID = "123e4567-e89b-12d3-a456-426614174000";
export const testStackId = (deploymentId: string): string =>
  "OpenCodeBazook-" + deploymentId;
export const testBucketName = (deploymentId: string): string =>
  "opencode-bazook-" + deploymentId;
export const testSecretsParameterName = (deploymentId: string): string =>
  "/opencode-bazook/" + deploymentId + "/secrets.env";
export const testTailscaleAuthKeyParameterName = (
  deploymentId: string,
): string => "/opencode-bazook/" + deploymentId + "/tailscale-auth-key";
export const TEST_STACK_ID = testStackId(TEST_DEPLOYMENT_ID);
export const TEST_BUCKET_NAME = testBucketName(TEST_DEPLOYMENT_ID);
export const TEST_SECRETS_PARAMETER_NAME =
  testSecretsParameterName(TEST_DEPLOYMENT_ID);
export const TEST_TAILSCALE_AUTH_KEY_PARAMETER_NAME =
  testTailscaleAuthKeyParameterName(TEST_DEPLOYMENT_ID);

export const identity: AwsIdentity = {
  profile: "dev",
  account: "123456789012",
  arn: "arn:aws:iam::123456789012:user/operator",
  defaultRegion: "eu-west-2",
};

export const outputs: DeploymentOutputs = {
  PublicIp: "203.0.113.10",
  BucketName: TEST_BUCKET_NAME,
  Hostname: "opencode.example.com",
  InstanceName: "opencode-bazook",
  OpenCodeUrl: "https://opencode.example.com",
};

export const makeRequest = (input: unknown = {}): DeploymentRequest =>
  Schema.decodeUnknownSync(DeploymentRequest)(input);

export const existingSecrets: SsmSecretsAdapter = {
  getSecretsParameter: () =>
    Effect.succeed({ status: "found", value: "OPENCODE_PASSWORD=existing" }),
};

export type WaitForSnapshot = (
  id: string,
  predicate: (snapshot: DeploymentSnapshot) => boolean,
) => Effect.Effect<DeploymentSnapshot, DeploymentNotFound>;

const makeWaitForSnapshot = (
  service: DeploymentServiceService,
  changes: PubSub.Subscription<string>,
): WaitForSnapshot => {
  return (id, predicate) =>
    Effect.gen(function* () {
      while (true) {
        const current = yield* service.get(id);
        if (predicate(current)) {
          return current;
        }
        yield* PubSub.take(changes);
      }
    });
};

export const withService = <A, E>(
  adapter: TestCdkToolkitAdapter,
  f: (
    service: DeploymentServiceService,
    waitForSnapshot: WaitForSnapshot,
  ) => Effect.Effect<A, E>,
  options: DeploymentServiceOptions = {},
  ssm: SsmSecretsAdapter = existingSecrets,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const changes = yield* PubSub.unbounded<string>();
      const subscription = yield* PubSub.subscribe(changes);
      const existingOnChange = options.onChange;
      const context = yield* Layer.build(
        makeDeploymentServiceLive({
          ...options,
          onChange: (snapshot) =>
            Effect.gen(function* () {
              if (existingOnChange !== undefined) {
                yield* existingOnChange(snapshot);
              }
              yield* PubSub.publish(changes, snapshot.id);
            }),
        }).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(CdkToolkit, completeCdkToolkitAdapter(adapter)),
              Layer.succeed(SsmSecrets, ssm),
            ),
          ),
        ),
      );
      const service = Context.get(context, DeploymentService);
      return yield* f(service, makeWaitForSnapshot(service, subscription));
    }),
  );

export const required = <T>(value: T | undefined, label: string): T => {
  if (value === undefined) {
    throw new Error("missing " + label);
  }
  return value;
};

export const assertOrderedEvents = (snapshot: DeploymentSnapshot) => {
  let expected = 1;
  for (const event of snapshot.events) {
    assert.strictEqual(event.seq, expected);
    expected += 1;
    assert.isString(event.timestamp);
    assert.include(["info", "warn", "error"], event.level);
    assert.isString(event.message);
  }
  assert.strictEqual(snapshot.lastSeq, snapshot.events.length);
};
