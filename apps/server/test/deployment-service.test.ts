import { assert, describe, it } from "@effect/vitest";
import { Context, Deferred, Effect, Layer, Schema } from "effect";
import {
  ConnectorConflict,
  ConnectorInvalidRequest,
  ConnectorNotFound,
  DeploymentRequest,
  type AwsIdentity,
  type DeploymentOutputs,
  type DeploymentSnapshot,
} from "@opencode-bazook/contracts";
import {
  CdkToolkit,
  CdkToolkitError,
  type CdkToolkitAdapter,
  type CdkToolkitDeploymentInput,
} from "../src/deployments/cdk-toolkit.ts";
import {
  DeploymentService,
  DeploymentServiceLive,
  makeDeploymentServiceLive,
  type DeploymentServiceService,
} from "../src/deployments/service.ts";

const identity: AwsIdentity = {
  profile: "dev",
  account: "123456789012",
  arn: "arn:aws:iam::123456789012:user/operator",
  defaultRegion: "eu-west-2",
};

const outputs: DeploymentOutputs = {
  PublicIp: "203.0.113.10",
  BucketName: "opencode-bazook-123456789012",
  Hostname: "opencode.example.com",
  InstanceName: "opencode-bazook",
  OpenCodeUrl: "https://opencode.example.com",
};

const makeRequest = (input: unknown = {}): DeploymentRequest =>
  Schema.decodeUnknownSync(DeploymentRequest)(input);

const withService = <A, E>(
  adapter: CdkToolkitAdapter,
  f: (service: DeploymentServiceService) => Effect.Effect<A, E>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const context = yield* Layer.build(
        makeDeploymentServiceLive({ toolkit: adapter }),
      );
      return yield* f(Context.get(context, DeploymentService));
    }),
  );

const waitForSnapshot = (
  service: DeploymentServiceService,
  id: string,
  predicate: (snapshot: DeploymentSnapshot) => boolean,
) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const snapshot = yield* service.get(id);
      if (predicate(snapshot)) {
        return snapshot;
      }
      yield* Effect.sleep("10 millis");
    }
    return yield* Effect.die(new Error("timed out waiting for snapshot"));
  });

const required = <T>(value: T | undefined, label: string): T => {
  if (value === undefined) {
    throw new Error("missing " + label);
  }
  return value;
};

const assertOrderedEvents = (snapshot: DeploymentSnapshot) => {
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

describe("DeploymentService", () => {
  it.live(
    "runs asynchronously through phases and exposes ordered events and outputs",
    () =>
      withService(
        {
          deploy: (input) =>
            Effect.gen(function* () {
              yield* input.onPhase("synthesizing");
              yield* input.onEvent("info", "synthesizing stack");
              yield* input.onPhase("deploying");
              yield* input.onEvent("warn", "deploying stack");
              yield* input.onPhase("finalizing");
              yield* input.onEvent("info", "fetching outputs");
              return outputs;
            }),
        },
        (service) =>
          Effect.gen(function* () {
            const created = yield* service.create(makeRequest(), identity);
            assert.isString(created.id);

            const snapshot = yield* waitForSnapshot(
              service,
              created.id,
              (current) => current.status === "succeeded",
            );
            assert.strictEqual(snapshot.id, created.id);
            assert.strictEqual(snapshot.stackId, "OpenCodeBazook");
            assert.strictEqual(snapshot.status, "succeeded");
            assert.strictEqual(snapshot.phase, "finalizing");
            assert.isString(snapshot.createdAt);
            assert.isString(snapshot.startedAt);
            assert.isString(snapshot.finishedAt);
            assert.strictEqual(snapshot.truncated, false);
            assert.deepStrictEqual(snapshot.outputs, outputs);
            assert.isUndefined(snapshot.error);
            assert.isAtLeast(snapshot.events.length, 6);
            assertOrderedEvents(snapshot);
            assert.ok(
              snapshot.events.some((event) =>
                event.message.toLowerCase().includes("synthesizing"),
              ),
            );
            assert.ok(
              snapshot.events.some(
                (event) => event.message === "deploying stack",
              ),
            );
          }),
      ),
  );

  it.live(
    "rejects a concurrent create with 409 until the active deployment finishes",
    () =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        yield* withService(
          {
            deploy: (input) =>
              Effect.gen(function* () {
                yield* input.onPhase("synthesizing");
                yield* input.onEvent("info", "held open");
                yield* Deferred.await(gate);
                yield* input.onPhase("finalizing");
                return outputs;
              }),
          },
          (service) =>
            Effect.gen(function* () {
              const first = yield* service.create(makeRequest(), identity);
              const conflict = yield* service
                .create(makeRequest(), identity)
                .pipe(Effect.flip);
              assert.instanceOf(conflict, ConnectorConflict);

              yield* waitForSnapshot(service, first.id, (snapshot) =>
                snapshot.events.some((event) => event.message === "held open"),
              );
              const running = yield* service.get(first.id);
              assert.strictEqual(running.status, "running");
              assert.strictEqual(running.phase, "synthesizing");
              assert.isNull(running.finishedAt);

              yield* Deferred.succeed(gate, undefined);
              const succeeded = yield* waitForSnapshot(
                service,
                first.id,
                (snapshot) => snapshot.status === "succeeded",
              );
              assert.deepStrictEqual(succeeded.outputs, outputs);
              assert.isString(succeeded.finishedAt);

              const next = yield* service.create(makeRequest(), identity);
              assert.notStrictEqual(next.id, first.id);
              yield* waitForSnapshot(
                service,
                next.id,
                (snapshot) => snapshot.status === "succeeded",
              );
            }),
        );
      }),
  );

  it.live(
    "marks synth failures failed with the last phase and clear error",
    () =>
      withService(
        {
          deploy: (input) =>
            Effect.gen(function* () {
              yield* input.onPhase("synthesizing");
              return yield* Effect.fail(
                new CdkToolkitError("synth", "Synthesis failed: boom"),
              );
            }),
        },
        (service) =>
          Effect.gen(function* () {
            const created = yield* service.create(makeRequest(), identity);
            const failed = yield* waitForSnapshot(
              service,
              created.id,
              (snapshot) => snapshot.status === "failed",
            );
            assert.strictEqual(failed.phase, "synthesizing");
            assert.isString(failed.finishedAt);
            assert.deepStrictEqual(failed.error, {
              message: "Synthesis failed: boom",
              kind: "synth",
            });
            assert.isUndefined(failed.outputs);
            assertOrderedEvents(failed);
          }),
      ),
  );

  it.live(
    "marks output retrieval failures failed while keeping finalizing phase",
    () =>
      withService(
        {
          deploy: (input) =>
            Effect.gen(function* () {
              yield* input.onPhase("finalizing");
              return yield* Effect.fail(
                new CdkToolkitError(
                  "outputs",
                  "The stack may have deployed successfully, but its outputs are unavailable: denied",
                ),
              );
            }),
        },
        (service) =>
          Effect.gen(function* () {
            const created = yield* service.create(makeRequest(), identity);
            const failed = yield* waitForSnapshot(
              service,
              created.id,
              (snapshot) => snapshot.status === "failed",
            );
            assert.strictEqual(failed.phase, "finalizing");
            assert.strictEqual(failed.error?.kind, "outputs");
            assert.include(
              failed.error?.message ?? "",
              "outputs are unavailable",
            );
            assert.isUndefined(failed.outputs);
          }),
      ),
  );

  it.live(
    "records the bootstrapping phase and continues the same deployment to success",
    () =>
      withService(
        {
          deploy: (input) =>
            Effect.gen(function* () {
              yield* input.onPhase("bootstrapping");
              yield* input.onEvent("info", "bootstrapping environment");
              yield* input.onPhase("synthesizing");
              yield* input.onPhase("deploying");
              yield* input.onPhase("finalizing");
              return outputs;
            }),
        },
        (service) =>
          Effect.gen(function* () {
            const created = yield* service.create(makeRequest(), identity);
            const snapshot = yield* waitForSnapshot(
              service,
              created.id,
              (current) => current.status === "succeeded",
            );
            assert.strictEqual(snapshot.status, "succeeded");
            assert.strictEqual(snapshot.phase, "finalizing");
            assert.deepStrictEqual(snapshot.outputs, outputs);
            assert.ok(
              snapshot.events.some(
                (event) => event.message === "Phase: bootstrapping",
              ),
            );
            assert.ok(
              snapshot.events.some(
                (event) => event.message === "bootstrapping environment",
              ),
            );
            assertOrderedEvents(snapshot);
          }),
      ),
  );

  it.live(
    "marks bootstrap failures failed in the bootstrapping phase with no outputs",
    () =>
      withService(
        {
          deploy: (input) =>
            Effect.gen(function* () {
              yield* input.onPhase("bootstrapping");
              return yield* Effect.fail(
                new CdkToolkitError(
                  "bootstrap",
                  "CDK bootstrap failed: bootstrap denied",
                ),
              );
            }),
        },
        (service) =>
          Effect.gen(function* () {
            const created = yield* service.create(makeRequest(), identity);
            const failed = yield* waitForSnapshot(
              service,
              created.id,
              (snapshot) => snapshot.status === "failed",
            );
            assert.strictEqual(failed.phase, "bootstrapping");
            assert.deepStrictEqual(failed.error, {
              message: "CDK bootstrap failed: bootstrap denied",
              kind: "bootstrap",
            });
            assert.isUndefined(failed.outputs);
            assert.isString(failed.finishedAt);
            assert.ok(
              failed.events.every(
                (event) => event.message !== "Phase: synthesizing",
              ),
            );
            assertOrderedEvents(failed);
          }),
      ),
  );

  it.live(
    "propagates identity account, profile, region override, and context to the adapter",
    () =>
      Effect.gen(function* () {
        let captured: CdkToolkitDeploymentInput | undefined;
        yield* withService(
          {
            deploy: (input) =>
              Effect.gen(function* () {
                captured = input;
                yield* input.onPhase("synthesizing");
                return outputs;
              }),
          },
          (service) =>
            Effect.gen(function* () {
              const created = yield* service.create(
                makeRequest({
                  region: "us-east-1",
                  instanceName: "bazook",
                  hostname: "oc.example.com",
                }),
                identity,
              );
              yield* waitForSnapshot(
                service,
                created.id,
                (snapshot) => snapshot.status === "succeeded",
              );
            }),
        );
        const input = required(captured, "adapter input");
        assert.strictEqual(input.stackId, "OpenCodeBazook");
        assert.strictEqual(input.account, "123456789012");
        assert.strictEqual(input.region, "us-east-1");
        assert.strictEqual(input.profile, "dev");
        assert.strictEqual(input.config.instanceName, "bazook");
        assert.strictEqual(input.config.region, "us-east-1");
        assert.deepStrictEqual(input.context, {
          instanceName: "bazook",
          hostname: "oc.example.com",
        });
      }),
  );

  it.live("validates statically before accepting and returns 400 errors", () =>
    withService(
      {
        deploy: () => Effect.die(new Error("must not run")),
      },
      (service) =>
        Effect.gen(function* () {
          const invalid = yield* service
            .create(makeRequest({ dnsMode: "route53" }), identity)
            .pipe(Effect.flip);
          assert.instanceOf(invalid, ConnectorInvalidRequest);
          assert.include(invalid.message, "hostedZoneId");
        }),
    ),
  );

  it.live("uses an injected CdkToolkit service layer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const adapter: CdkToolkitAdapter = {
          deploy: (input) =>
            Effect.gen(function* () {
              yield* input.onPhase("synthesizing");
              return outputs;
            }),
        };
        const context = yield* Layer.build(
          DeploymentServiceLive.pipe(
            Layer.provide(Layer.succeed(CdkToolkit, adapter)),
          ),
        );
        const service = Context.get(context, DeploymentService);
        const created = yield* service.create(makeRequest(), identity);
        const final = yield* waitForSnapshot(
          service,
          created.id,
          (snapshot) => snapshot.status === "succeeded",
        );
        assert.deepStrictEqual(final.outputs, outputs);
      }),
    ),
  );

  it.live("returns not found for an unknown deployment id", () =>
    withService(
      {
        deploy: () => Effect.die(new Error("must not run")),
      },
      (service) =>
        Effect.gen(function* () {
          const notFound = yield* service.get("missing-id").pipe(Effect.flip);
          assert.instanceOf(notFound, ConnectorNotFound);
        }),
    ),
  );
});
