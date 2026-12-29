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
  type DeploymentServiceOptions,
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
  options: DeploymentServiceOptions = {},
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const context = yield* Layer.build(
        makeDeploymentServiceLive(options).pipe(
          Layer.provide(Layer.succeed(CdkToolkit, adapter)),
        ),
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
                new CdkToolkitError({
                  kind: "synth",
                  message: "Synthesis failed: boom",
                }),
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

  it.live("maps non-toolkit errors without duck-typing an error kind", () =>
    withService(
      {
        deploy: () =>
          Effect.die(
            Object.assign(new Error("unexpected crash"), { kind: "deploy" }),
          ),
      },
      (service) =>
        Effect.gen(function* () {
          const created = yield* service.create(makeRequest(), identity);
          const failed = yield* waitForSnapshot(
            service,
            created.id,
            (snapshot) => snapshot.status === "failed",
          );
          assert.deepStrictEqual(failed.error, {
            message: "unexpected crash",
          });
          assert.isUndefined(failed.error?.kind);
        }),
    ),
  );

  it("requires CdkToolkit in the production layer type", () => {
    // @ts-expect-error DeploymentServiceLive requires a CdkToolkit layer
    const missing: Layer.Layer<DeploymentService, never, never> =
      DeploymentServiceLive;
    assert.strictEqual(missing, DeploymentServiceLive);
  });

  it.live(
    "marks output retrieval failures failed while keeping finalizing phase",
    () =>
      withService(
        {
          deploy: (input) =>
            Effect.gen(function* () {
              yield* input.onPhase("finalizing");
              return yield* Effect.fail(
                new CdkToolkitError({
                  kind: "outputs",
                  message:
                    "The stack may have deployed successfully, but its outputs are unavailable: denied",
                }),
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
                new CdkToolkitError({
                  kind: "bootstrap",
                  message: "CDK bootstrap failed: bootstrap denied",
                }),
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

  it.live("filters events by afterSeq without repeating earlier events", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      yield* withService(
        {
          deploy: (input) =>
            Effect.gen(function* () {
              yield* input.onPhase("synthesizing");
              yield* input.onEvent("info", "first event");
              yield* Deferred.await(gate);
              yield* input.onEvent("info", "second event");
              yield* input.onPhase("finalizing");
              return outputs;
            }),
        },
        (service) =>
          Effect.gen(function* () {
            const created = yield* service.create(makeRequest(), identity);
            yield* waitForSnapshot(service, created.id, (snapshot) =>
              snapshot.events.some((event) => event.message === "first event"),
            );

            const initial = yield* service.get(created.id);
            const firstEvent = required(
              initial.events.find((event) => event.message === "first event"),
              "first event",
            );
            const before = yield* service.get(created.id, {
              afterSeq: firstEvent.seq - 1,
            });
            assert.ok(
              before.events.some((event) => event.seq === firstEvent.seq),
            );
            assert.ok(
              before.events.every((event) => event.seq >= firstEvent.seq),
            );
            assert.strictEqual(before.lastSeq, initial.lastSeq);
            assert.strictEqual(before.truncated, initial.truncated);

            const atCursor = yield* service.get(created.id, {
              afterSeq: firstEvent.seq,
            });
            assert.ok(
              atCursor.events.every((event) => event.seq > firstEvent.seq),
            );
            assert.ok(
              atCursor.events.every((event) => event.message !== "first event"),
            );
            assert.strictEqual(atCursor.lastSeq, initial.lastSeq);

            const idlePoll = yield* service.get(created.id, {
              afterSeq: atCursor.lastSeq,
            });
            assert.deepStrictEqual(idlePoll.events, []);
            assert.strictEqual(idlePoll.lastSeq, atCursor.lastSeq);

            yield* Deferred.succeed(gate, undefined);
            const terminal = yield* waitForSnapshot(
              service,
              created.id,
              (snapshot) => snapshot.status === "succeeded",
            );
            const afterPoll = yield* service.get(created.id, {
              afterSeq: atCursor.lastSeq,
            });
            assert.isAbove(afterPoll.events.length, 0);
            assert.ok(
              afterPoll.events.every((event) => event.seq > atCursor.lastSeq),
            );
            assert.strictEqual(
              afterPoll.events[afterPoll.events.length - 1]?.seq,
              terminal.lastSeq,
            );
            assert.ok(
              afterPoll.events.some(
                (event) => event.message === "second event",
              ),
            );

            const repeated = yield* service.get(created.id, {
              afterSeq: terminal.lastSeq,
            });
            assert.deepStrictEqual(repeated.events, []);
            assert.strictEqual(repeated.lastSeq, terminal.lastSeq);
            assert.strictEqual(repeated.status, "succeeded");
            assert.deepStrictEqual(repeated.outputs, outputs);
          }),
      );
    }),
  );

  it.live("redacts and truncates event messages to 4 KiB", () =>
    withService(
      {
        deploy: (input) =>
          Effect.gen(function* () {
            const long = "x".repeat(5000);
            yield* input.onEvent(
              "info",
              "Authorization: Bearer super-secret-token",
            );
            yield* input.onEvent(
              "warn",
              "AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE aws_secret_access_key=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
            );
            yield* input.onEvent(
              "info",
              "export TAILSCALE_AUTHKEY=tskey-auth-secret123\nOPENCODE_PASSWORD=hunter2",
            );
            yield* input.onEvent("info", long);
            yield* input.onEvent("info", "😀".repeat(2000));
            return outputs;
          }),
      },
      (service) =>
        Effect.gen(function* () {
          const created = yield* service.create(makeRequest(), identity);
          const final = yield* waitForSnapshot(
            service,
            created.id,
            (snapshot) => snapshot.status === "succeeded",
          );
          const serialized = JSON.stringify(final.events);
          assert.notInclude(serialized, "super-secret-token");
          assert.notInclude(serialized, "AKIAIOSFODNN7EXAMPLE");
          assert.notInclude(
            serialized,
            "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
          );
          assert.notInclude(serialized, "tskey-auth-secret123");
          assert.notInclude(serialized, "hunter2");
          assert.include(serialized, "REDACTED");

          const longEvent = required(
            final.events.find((event) => event.message.startsWith("xxxx")),
            "truncated event",
          );
          assert.isAtMost(
            new TextEncoder().encode(longEvent.message).length,
            4096,
          );
          assert.isAtMost(longEvent.message.length, 4096);
          assert.isAbove(longEvent.message.length, 0);

          const unicodeEvent = required(
            final.events.find((event) => event.message.startsWith("😀")),
            "truncated unicode event",
          );
          assert.isAtMost(
            new TextEncoder().encode(unicodeEvent.message).length,
            4096,
          );
          assert.notInclude(unicodeEvent.message, "\uFFFD");
        }),
    ),
  );

  it.live("keeps at most 1000 events and marks snapshots truncated", () =>
    withService(
      {
        deploy: (input) =>
          Effect.gen(function* () {
            yield* input.onPhase("synthesizing");
            for (let index = 1; index <= 1005; index += 1) {
              yield* input.onEvent("info", "event " + index);
            }
            return outputs;
          }),
      },
      (service) =>
        Effect.gen(function* () {
          const created = yield* service.create(makeRequest(), identity);
          const final = yield* waitForSnapshot(
            service,
            created.id,
            (snapshot) => snapshot.status === "succeeded",
          );
          assert.strictEqual(final.truncated, true);
          assert.strictEqual(final.events.length, 1000);
          assert.strictEqual(
            final.events[0]?.seq,
            final.lastSeq - final.events.length + 1,
          );
          assert.strictEqual(final.events.at(-1)?.seq, final.lastSeq);
          for (let index = 1; index < final.events.length; index += 1) {
            assert.strictEqual(
              final.events[index]?.seq,
              final.events[index - 1].seq + 1,
            );
          }
          assert.isAbove(final.lastSeq, 1005);
        }),
    ),
  );

  it.live(
    "lists recent summaries newest first without events or outputs",
    () => {
      let tick = 0;
      const now = () =>
        new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString();
      return Effect.gen(function* () {
        yield* withService(
          {
            deploy: (input) =>
              Effect.gen(function* () {
                yield* input.onEvent("info", "ok");
                return outputs;
              }),
          },
          (service) =>
            Effect.gen(function* () {
              const first = yield* service.create(makeRequest(), identity);
              yield* waitForSnapshot(
                service,
                first.id,
                (snapshot) => snapshot.status === "succeeded",
              );
              const second = yield* service.create(makeRequest(), identity);
              yield* waitForSnapshot(
                service,
                second.id,
                (snapshot) => snapshot.status === "succeeded",
              );
              const list = yield* service.list();
              assert.deepStrictEqual(
                list.map((summary) => summary.id),
                [second.id, first.id],
              );
              for (const summary of list) {
                assert.strictEqual(summary.status, "succeeded");
                assert.isString(summary.createdAt);
                assert.isUndefined(Reflect.get(summary, "events"));
                assert.isUndefined(Reflect.get(summary, "outputs"));
                assert.isUndefined(Reflect.get(summary, "error"));
              }
            }),
          { now },
        );
      });
    },
  );

  it.live(
    "retains the last 20 finished deployments and never evicts the active one",
    () =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        let hold = false;
        yield* withService(
          {
            deploy: () =>
              Effect.gen(function* () {
                if (hold) {
                  yield* Deferred.await(gate);
                }
                return outputs;
              }),
          },
          (service) =>
            Effect.gen(function* () {
              const completed: Array<string> = [];
              for (let index = 0; index < 20; index += 1) {
                const created = yield* service.create(makeRequest(), identity);
                completed.push(created.id);
                yield* waitForSnapshot(
                  service,
                  created.id,
                  (snapshot) => snapshot.status === "succeeded",
                );
              }

              hold = true;
              const active = yield* service.create(makeRequest(), identity);
              yield* waitForSnapshot(
                service,
                active.id,
                (snapshot) => snapshot.status === "running",
              );

              const withActive = yield* service.list();
              assert.strictEqual(withActive.length, 21);
              assert.strictEqual(withActive[0]?.id, active.id);
              assert.strictEqual(withActive[0]?.status, "running");
              for (const id of completed) {
                assert.ok(withActive.some((summary) => summary.id === id));
              }

              yield* Deferred.succeed(gate, undefined);
              yield* waitForSnapshot(
                service,
                active.id,
                (snapshot) => snapshot.status === "succeeded",
              );

              const afterFinish = yield* service.list();
              assert.strictEqual(afterFinish.length, 20);
              assert.strictEqual(afterFinish[0]?.id, active.id);
              assert.ok(
                afterFinish.every((summary) => summary.status === "succeeded"),
              );
              assert.ok(
                afterFinish.every((summary) => summary.id !== completed[0]),
              );
              for (const id of completed.slice(1)) {
                assert.ok(afterFinish.some((summary) => summary.id === id));
              }
              const evicted = yield* service
                .get(completed[0])
                .pipe(Effect.flip);
              assert.instanceOf(evicted, ConnectorNotFound);
            }),
        );
      }),
  );

  it.live(
    "releases single-flight after failure so a later deployment can run",
    () => {
      let attempts = 0;
      return withService(
        {
          deploy: (input) =>
            Effect.gen(function* () {
              attempts += 1;
              yield* input.onPhase("synthesizing");
              if (attempts === 1) {
                return yield* Effect.fail(
                  new CdkToolkitError({
                    kind: "deploy",
                    message: "Deployment failed: first",
                  }),
                );
              }
              return outputs;
            }),
        },
        (service) =>
          Effect.gen(function* () {
            const first = yield* service.create(makeRequest(), identity);
            const failed = yield* waitForSnapshot(
              service,
              first.id,
              (snapshot) => snapshot.status === "failed",
            );
            assert.strictEqual(failed.status, "failed");

            const second = yield* service.create(makeRequest(), identity);
            const succeeded = yield* waitForSnapshot(
              service,
              second.id,
              (snapshot) => snapshot.status === "succeeded",
            );
            assert.deepStrictEqual(succeeded.outputs, outputs);
          }),
      );
    },
  );
});
