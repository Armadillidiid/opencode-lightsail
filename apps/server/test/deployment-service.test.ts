import { assert, describe, it } from "@effect/vitest";
import { Context, Deferred, Effect, Layer } from "effect";
import {
  DeploymentConflict,
  DeploymentInvalidRequest,
  DeploymentNotFound,
} from "../src/deployments/errors.ts";
import {
  CdkToolkit,
  CdkToolkitError,
  type CdkToolkitAdapter,
  type CdkToolkitDeleteInput,
  type CdkToolkitDeploymentInput,
} from "../src/deployments/cdk-toolkit.ts";
import { DeploymentService } from "../src/deployments/service.ts";
import { SsmSecrets } from "../src/deployments/ssm.ts";
import {
  TEST_DEPLOYMENT_ID,
  TEST_STACK_ID,
  assertOrderedEvents,
  existingSecrets,
  identity,
  makeRequest,
  outputs,
  required,
  testBucketName,
  testSecretsParameterName,
  testStackId,
  waitForSnapshot,
  withService,
} from "./helpers/deployment.ts";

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
            assert.match(
              created.id,
              /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
            );
            assert.strictEqual(snapshot.stackId, testStackId(created.id));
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
              assert.instanceOf(conflict, DeploymentConflict);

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

  it("keeps CdkToolkit and SsmSecrets visible in the production layer type", () => {
    // @ts-expect-error DeploymentService.layerNoDeps requires CdkToolkit and SsmSecrets layers
    const missing: Layer.Layer<DeploymentService, never, never> =
      DeploymentService.layerNoDeps;
    assert.strictEqual(missing, DeploymentService.layerNoDeps);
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
    () => {
      return Effect.gen(function* () {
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
              assert.strictEqual(created.id, TEST_DEPLOYMENT_ID);
              const snapshot = yield* waitForSnapshot(
                service,
                created.id,
                (current) => current.status === "succeeded",
              );
              assert.strictEqual(snapshot.stackId, TEST_STACK_ID);
            }),
          { makeId: () => TEST_DEPLOYMENT_ID },
        );
        const input = required(captured, "adapter input");
        assert.strictEqual(input.identity.id, TEST_DEPLOYMENT_ID);
        assert.strictEqual(input.identity.stackId, TEST_STACK_ID);
        assert.strictEqual(input.account, "123456789012");
        assert.strictEqual(input.region, "us-east-1");
        assert.strictEqual(input.profile, "dev");
        assert.strictEqual(input.config.deploymentId, TEST_DEPLOYMENT_ID);
        assert.strictEqual(input.config.instanceName, "bazook");
        assert.strictEqual(input.config.region, "us-east-1");
        assert.deepStrictEqual(input.context, {
          deploymentId: TEST_DEPLOYMENT_ID,
          instanceName: "bazook",
          hostname: "oc.example.com",
        });
      });
    },
  );

  it.live(
    "creates a distinct stack name and namespaced defaults for each deployment",
    () =>
      Effect.gen(function* () {
        const captured: Array<CdkToolkitDeploymentInput> = [];
        yield* withService(
          {
            deploy: (input) =>
              Effect.gen(function* () {
                captured.push(input);
                yield* input.onPhase("synthesizing");
                return outputs;
              }),
          },
          (service) =>
            Effect.gen(function* () {
              const first = yield* service.create(makeRequest(), identity);
              const firstFinal = yield* waitForSnapshot(
                service,
                first.id,
                (snapshot) => snapshot.status === "succeeded",
              );
              const second = yield* service.create(makeRequest(), identity);
              const secondFinal = yield* waitForSnapshot(
                service,
                second.id,
                (snapshot) => snapshot.status === "succeeded",
              );
              assert.notStrictEqual(first.id, second.id);
              assert.strictEqual(firstFinal.stackId, testStackId(first.id));
              assert.strictEqual(secondFinal.stackId, testStackId(second.id));
              assert.notStrictEqual(firstFinal.stackId, secondFinal.stackId);
            }),
        );
        assert.strictEqual(captured.length, 2);
        assert.isDefined(captured[0]);
        assert.isDefined(captured[1]);
        for (const input of [captured[0], captured[1]]) {
          assert.isDefined(input);
          const deploymentId = input.identity.id;
          assert.strictEqual(input.config.deploymentId, deploymentId);
          assert.strictEqual(input.identity.stackId, testStackId(deploymentId));
          assert.strictEqual(input.context.deploymentId, deploymentId);
          assert.strictEqual(
            input.config.bucketName,
            testBucketName(deploymentId),
          );
          assert.strictEqual(
            input.config.secretsParameterName,
            testSecretsParameterName(deploymentId),
          );
        }
        assert.notStrictEqual(
          captured[0]?.config.deploymentId,
          captured[1]?.config.deploymentId,
        );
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
          assert.instanceOf(invalid, DeploymentInvalidRequest);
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
          delete: () =>
            Effect.die(new Error("CdkToolkit.delete is not used in this test")),
        };
        const context = yield* Layer.build(
          DeploymentService.layerNoDeps.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(CdkToolkit, adapter),
                Layer.succeed(SsmSecrets, existingSecrets),
              ),
            ),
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
          assert.instanceOf(notFound, DeploymentNotFound);
          assert.strictEqual(notFound.deploymentId, "missing-id");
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
                assert.strictEqual(summary.stackId, testStackId(summary.id));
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
              assert.instanceOf(evicted, DeploymentNotFound);
            }),
        );
      }),
  );

  it.live(
    "retains deleted tombstones independently without evicting visible finished history",
    () =>
      withService(
        {
          deploy: () => Effect.succeed(outputs),
          delete: () => Effect.void,
        },
        (service) =>
          Effect.gen(function* () {
            const visible: string[] = [];
            for (let index = 0; index < 19; index += 1) {
              const created = yield* service.create(makeRequest(), identity);
              visible.push(created.id);
              yield* waitForSnapshot(
                service,
                created.id,
                (snapshot) => snapshot.status === "succeeded",
              );
            }
            const deleted = yield* service.create(makeRequest(), identity);
            yield* waitForSnapshot(
              service,
              deleted.id,
              (snapshot) => snapshot.status === "succeeded",
            );
            yield* service.delete(deleted.id);
            yield* waitForSnapshot(
              service,
              deleted.id,
              (snapshot) => snapshot.deletion.state === "deleted",
            );
            const extra = yield* service.create(makeRequest(), identity);
            visible.push(extra.id);
            yield* waitForSnapshot(
              service,
              extra.id,
              (snapshot) => snapshot.status === "succeeded",
            );

            const list = yield* service.list();
            assert.strictEqual(list.length, 20);
            for (const id of visible) {
              assert.ok(list.some((summary) => summary.id === id));
            }
            assert.ok(list.every((summary) => summary.id !== deleted.id));
            const tombstone = yield* service.get(deleted.id);
            assert.strictEqual(tombstone.deletion.state, "deleted");
          }),
      ),
  );

  it.live(
    "deletes a terminal deployment asynchronously with target metadata, events, and tombstone filtering",
    () =>
      Effect.gen(function* () {
        const deleteGate = yield* Deferred.make<void>();
        const deleteInputs: Array<CdkToolkitDeleteInput> = [];
        yield* withService(
          {
            deploy: () =>
              Effect.gen(function* () {
                yield* Effect.void;
                return outputs;
              }),
            delete: (input) =>
              Effect.gen(function* () {
                deleteInputs.push(input);
                yield* Deferred.await(deleteGate);
              }),
          },
          (service) =>
            Effect.gen(function* () {
              const created = yield* service.create(
                makeRequest({ region: "us-east-1" }),
                identity,
              );
              yield* waitForSnapshot(
                service,
                created.id,
                (snapshot) => snapshot.status === "succeeded",
              );

              const before = yield* service.get(created.id);
              assert.strictEqual(before.deletion.state, "none");
              assert.isNull(before.deletion.startedAt);
              assert.isNull(before.deletion.finishedAt);

              const accepted = yield* service.delete(created.id);
              assert.strictEqual(accepted.status, "succeeded");
              assert.strictEqual(accepted.deletion.state, "deleting");
              assert.isString(accepted.deletion.startedAt);
              assert.isNull(accepted.deletion.finishedAt);
              assert.notProperty(accepted.deletion, "error");
              assert.include(
                accepted.events.map((event) => event.message),
                "Deletion started",
              );
              assert.isUndefined(Reflect.get(accepted, "target"));
              assert.notInclude(JSON.stringify(accepted), "123456789012");

              const duringList = yield* service.list();
              const duringSummary = required(
                duringList.find((summary) => summary.id === created.id),
                "deleting summary",
              );
              assert.strictEqual(duringSummary.deletion.state, "deleting");
              assert.isString(duringSummary.deletion.startedAt);

              yield* Deferred.succeed(deleteGate, undefined);
              const deleted = yield* waitForSnapshot(
                service,
                created.id,
                (snapshot) => snapshot.deletion.state === "deleted",
              );
              assert.strictEqual(deleted.status, "succeeded");
              assert.strictEqual(deleted.deletion.state, "deleted");
              assert.isString(deleted.deletion.startedAt);
              assert.isString(deleted.deletion.finishedAt);
              assert.notProperty(deleted.deletion, "error");
              assert.include(
                deleted.events.map((event) => event.message),
                "Deletion completed",
              );
              assert.strictEqual(deleteInputs.length, 1);
              const deleteInput = required(deleteInputs[0], "delete input");
              assert.strictEqual(deleteInput.identity.id, created.id);
              assert.strictEqual(
                deleteInput.identity.stackId,
                testStackId(created.id),
              );
              assert.strictEqual(deleteInput.region, "us-east-1");
              assert.strictEqual(deleteInput.profile, "dev");

              const afterList = yield* service.list();
              assert.ok(
                afterList.every((summary) => summary.id !== created.id),
              );
              const tombstone = yield* service.get(created.id);
              assert.strictEqual(tombstone.deletion.state, "deleted");
            }),
        );
      }),
  );

  it.live(
    "rejects deletion of a queued or running deployment with a typed conflict",
    () =>
      Effect.gen(function* () {
        const deployGate = yield* Deferred.make<void>();
        yield* withService(
          {
            deploy: () =>
              Effect.gen(function* () {
                yield* Deferred.await(deployGate);
                return outputs;
              }),
          },
          (service) =>
            Effect.gen(function* () {
              const created = yield* service.create(makeRequest(), identity);
              yield* waitForSnapshot(
                service,
                created.id,
                (snapshot) => snapshot.status === "running",
              );
              const conflict = yield* service
                .delete(created.id)
                .pipe(Effect.flip);
              assert.instanceOf(conflict, DeploymentConflict);
              assert.strictEqual(conflict.kind, "deployment_not_deletable");
              const snapshot = yield* service.get(created.id);
              assert.strictEqual(snapshot.deletion.state, "none");
              yield* Deferred.succeed(deployGate, undefined);
              yield* waitForSnapshot(
                service,
                created.id,
                (current) => current.status === "succeeded",
              );
            }),
        );
      }),
  );

  it.live("locks new deployments and other deletions while deleting", () =>
    Effect.gen(function* () {
      const deleteGate = yield* Deferred.make<void>();
      const deleteInputs: Array<CdkToolkitDeleteInput> = [];
      yield* withService(
        {
          deploy: () =>
            Effect.gen(function* () {
              yield* Effect.void;
              return outputs;
            }),
          delete: (input) =>
            Effect.gen(function* () {
              deleteInputs.push(input);
              if (deleteInputs.length === 1) {
                yield* Deferred.await(deleteGate);
              }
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

            yield* service.delete(first.id);

            const createConflict = yield* service
              .create(makeRequest(), identity)
              .pipe(Effect.flip);
            assert.instanceOf(createConflict, DeploymentConflict);
            assert.strictEqual(createConflict.kind, "active_operation");

            const otherDelete = yield* service
              .delete(second.id)
              .pipe(Effect.flip);
            assert.instanceOf(otherDelete, DeploymentConflict);
            assert.strictEqual(otherDelete.kind, "active_operation");

            const repeatDelete = yield* service
              .delete(first.id)
              .pipe(Effect.flip);
            assert.instanceOf(repeatDelete, DeploymentConflict);
            assert.strictEqual(repeatDelete.kind, "deletion_in_progress");

            yield* Deferred.succeed(deleteGate, undefined);
            yield* waitForSnapshot(
              service,
              first.id,
              (snapshot) => snapshot.deletion.state === "deleted",
            );
            const third = yield* service.create(makeRequest(), identity);
            yield* waitForSnapshot(
              service,
              third.id,
              (snapshot) => snapshot.status === "succeeded",
            );
            const secondDeleted = yield* service.delete(second.id);
            assert.strictEqual(secondDeleted.deletion.state, "deleting");
            yield* waitForSnapshot(
              service,
              second.id,
              (snapshot) => snapshot.deletion.state === "deleted",
            );
            const alreadyDeleted = yield* service
              .delete(first.id)
              .pipe(Effect.flip);
            assert.instanceOf(alreadyDeleted, DeploymentConflict);
            assert.strictEqual(alreadyDeleted.kind, "already_deleted");
          }),
      );
    }),
  );

  it.live("records sanitized deletion failure and allows retry", () =>
    Effect.gen(function* () {
      const deleteGate = yield* Deferred.make<void>();
      let attempts = 0;
      yield* withService(
        {
          deploy: () =>
            Effect.gen(function* () {
              yield* Effect.void;
              return outputs;
            }),
          delete: () =>
            Effect.gen(function* () {
              attempts += 1;
              if (attempts === 1) {
                return yield* Effect.fail(
                  new CdkToolkitError({
                    kind: "delete",
                    message:
                      "Stack deletion failed: Authorization: Bearer super-secret-token denied",
                  }),
                );
              }
              yield* Deferred.await(deleteGate);
            }),
        },
        (service) =>
          Effect.gen(function* () {
            const created = yield* service.create(makeRequest(), identity);
            yield* waitForSnapshot(
              service,
              created.id,
              (snapshot) => snapshot.status === "succeeded",
            );
            const accepted = yield* service.delete(created.id);
            assert.strictEqual(accepted.deletion.state, "deleting");
            const failed = yield* waitForSnapshot(
              service,
              created.id,
              (snapshot) => snapshot.deletion.state === "failed",
            );
            assert.strictEqual(failed.deletion.state, "failed");
            if (failed.deletion.state !== "failed") {
              throw new Error("expected failed deletion state");
            }
            assert.isString(failed.deletion.startedAt);
            assert.isString(failed.deletion.finishedAt);
            const deletionError = required(
              failed.deletion.error,
              "deletion error",
            );
            assert.include(deletionError.message, "Stack deletion failed");
            assert.notInclude(deletionError.message, "super-secret-token");
            assert.include(deletionError.message, "REDACTED");
            assert.strictEqual(deletionError.kind, "delete");
            const failureEvent = required(
              failed.events.find(
                (event) =>
                  event.level === "error" &&
                  event.message.includes("Deletion failed"),
              ),
              "deletion failure event",
            );
            assert.notInclude(failureEvent.message, "super-secret-token");

            const listed = yield* service.list();
            const failedSummary = required(
              listed.find((summary) => summary.id === created.id),
              "failed deletion summary",
            );
            assert.strictEqual(failedSummary.deletion.state, "failed");
            if (failedSummary.deletion.state !== "failed") {
              throw new Error("expected failed deletion summary");
            }
            assert.include(
              failedSummary.deletion.error.message,
              "Stack deletion failed",
            );

            const retry = yield* service.delete(created.id);
            assert.strictEqual(retry.deletion.state, "deleting");
            assert.notProperty(retry.deletion, "error");
            yield* Deferred.succeed(deleteGate, undefined);
            const deleted = yield* waitForSnapshot(
              service,
              created.id,
              (snapshot) => snapshot.deletion.state === "deleted",
            );
            assert.strictEqual(attempts, 2);
            assert.notProperty(deleted.deletion, "error");
            assert.isString(deleted.deletion.finishedAt);
          }),
      );
    }),
  );

  it.live("returns not found when deleting an unknown deployment", () =>
    withService(
      {
        deploy: () => Effect.die(new Error("must not run")),
      },
      (service) =>
        Effect.gen(function* () {
          const missing = yield* service.delete("missing-id").pipe(Effect.flip);
          assert.instanceOf(missing, DeploymentNotFound);
          assert.strictEqual(missing.deploymentId, "missing-id");
        }),
    ),
  );
});
