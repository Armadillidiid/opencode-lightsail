import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect } from "effect";
import {
  DeploymentConflict,
  DeploymentNotFound,
} from "../src/deployments/errors.ts";
import {
  CdkToolkitError,
  type CdkToolkitDeleteInput,
} from "../src/deployments/cdk-toolkit.ts";
import {
  identity,
  makeRequest,
  outputs,
  required,
  testStackId,
  waitForSnapshot,
  withService,
} from "./helpers/deployment.ts";

describe("Deployment deletion", () => {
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
