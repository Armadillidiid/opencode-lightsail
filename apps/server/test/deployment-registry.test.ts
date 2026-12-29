import { assert, describe, it } from "@effect/vitest";
import type { DeploymentOutputs } from "@opencode-bazook/contracts";
import { MaxDeploymentEvents } from "../src/deployments/events.ts";
import {
  appendDeploymentEvent,
  appendEvent,
  createDeployment,
  deleteDeployment,
  DeletedTombstoneRetentionLimit,
  finishDeploymentDeletion,
  finishDeploymentFailure,
  finishDeploymentSuccess,
  FinishedRetentionLimit,
  initialRegistryState,
  listSummaries,
  NoDeletion,
  pruneFinished,
  revealDeploymentPassword,
  snapshotOf,
  startDeployment,
  updateDeploymentPhase,
  type DeploymentRecord,
  type RegistryState,
} from "../src/deployments/registry.ts";
import {
  InitialRevealSlot,
  type RevealResolution,
} from "../src/deployments/password-reveal.ts";

const outputs: DeploymentOutputs = {
  PublicIp: "203.0.113.10",
  BucketName: "opencode-bazook-id",
  Hostname: "opencode.example.com",
  InstanceName: "opencode-bazook",
  OpenCodeUrl: "https://opencode.example.com",
};

const identityOf = (id: string) => ({
  id,
  stackId: "OpenCodeBazook-" + id,
});

const recordOf = (
  id: string,
  order: number,
  overrides: Partial<DeploymentRecord> = {},
): DeploymentRecord => ({
  identity: identityOf(id),
  target: { region: "eu-west-2", profile: "dev" },
  status: "succeeded",
  phase: "finalizing",
  createdAt: "2026-01-01T00:00:00.000Z",
  startedAt: "2026-01-01T00:00:01.000Z",
  finishedAt: "2026-01-01T00:00:02.000Z",
  events: [],
  lastSeq: 0,
  truncated: false,
  order,
  deletion: NoDeletion,
  revealSlot: InitialRevealSlot,
  ...overrides,
});

const stateWith = (
  records: ReadonlyArray<DeploymentRecord>,
  active: RegistryState["active"] = null,
): RegistryState => ({
  records: new Map(records.map((record) => [record.identity.id, record])),
  active,
  nextOrder:
    records.reduce((maximum, record) => Math.max(maximum, record.order), -1) +
    1,
});

const queuedState = (id: string): RegistryState => {
  const transition = createDeployment(initialRegistryState(), {
    identity: identityOf(id),
    target: { region: "us-east-1", profile: null },
    createdAt: "2026-01-01T00:00:00.000Z",
    queuedTimestamp: "2026-01-01T00:00:00.001Z",
  });
  assert.strictEqual(transition.outcome, "created");
  if (transition.outcome !== "created") {
    throw new Error("expected created transition");
  }
  return transition.state;
};

describe("DeploymentRegistry transitions", () => {
  it("creates a queued deployment with sanitized initial event and active lock", () => {
    const transition = createDeployment(initialRegistryState(), {
      identity: identityOf("first"),
      target: { region: "us-east-1", profile: "dev" },
      createdAt: "created-at",
      queuedTimestamp: "queued-at",
    });
    assert.strictEqual(transition.outcome, "created");
    if (transition.outcome !== "created") {
      return;
    }
    assert.strictEqual(transition.state.nextOrder, 1);
    assert.deepStrictEqual(transition.state.active, {
      kind: "deployment",
      id: "first",
    });
    assert.strictEqual(transition.record.order, 0);
    assert.strictEqual(transition.record.status, "queued");
    assert.strictEqual(transition.record.phase, "queued");
    assert.strictEqual(transition.record.events.length, 1);
    assert.deepStrictEqual(transition.record.events[0], {
      seq: 1,
      timestamp: "queued-at",
      level: "info",
      message: "Deployment queued",
    });
    assert.deepStrictEqual(transition.record.deletion, {
      state: "none",
      startedAt: null,
      finishedAt: null,
    });

    const snapshot = snapshotOf(transition.record);
    assert.isUndefined(Reflect.get(snapshot, "target"));
    assert.isUndefined(
      Reflect.get(listSummaries(transition.state)[0], "target"),
    );
    assert.deepStrictEqual(snapshot.passwordReveal, {
      available: false,
      reason: "not_succeeded",
    });
  });

  it("rejects a concurrent create with the active operation kind", () => {
    const active = queuedState("first");
    const conflict = createDeployment(active, {
      identity: identityOf("second"),
      target: { region: "us-east-1", profile: "dev" },
      createdAt: "created-at",
      queuedTimestamp: "queued-at",
    });
    assert.strictEqual(conflict.outcome, "conflict");
    if (conflict.outcome !== "conflict") {
      return;
    }
    assert.strictEqual(conflict.decision.conflictKind, "active_operation");
    assert.strictEqual(
      conflict.decision.message,
      "A deployment is already queued or running.",
    );
    assert.strictEqual(conflict.state, active);

    const deleting = {
      ...stateWith([recordOf("existing", 0)], {
        kind: "deletion",
        id: "existing",
      }),
    };
    const deletingConflict = createDeployment(deleting, {
      identity: identityOf("second"),
      target: { region: "us-east-1", profile: "dev" },
      createdAt: "created-at",
      queuedTimestamp: "queued-at",
    });
    assert.strictEqual(deletingConflict.outcome, "conflict");
    if (deletingConflict.outcome !== "conflict") {
      return;
    }
    assert.strictEqual(
      deletingConflict.decision.message,
      "A deployment is being deleted.",
    );
  });

  it("runs queued deployments through start, phase, events, and success", () => {
    const state = queuedState("first");
    const started = startDeployment(
      state,
      "first",
      "started-at",
      "start-event",
    );
    let record = started.records.get("first");
    if (record === undefined) {
      return;
    }
    assert.strictEqual(record.status, "running");
    assert.strictEqual(record.startedAt, "started-at");
    assert.strictEqual(record.events.at(-1)?.message, "Deployment started");
    assert.strictEqual(startDeployment(started, "first", "x", "y"), started);

    const phased = updateDeploymentPhase(
      started,
      "first",
      "synthesizing",
      "phase-at",
    );
    record = phased.records.get("first");
    if (record === undefined) {
      return;
    }
    assert.strictEqual(record.phase, "synthesizing");
    assert.strictEqual(record.events.at(-1)?.message, "Phase: synthesizing");
    assert.strictEqual(
      updateDeploymentPhase(phased, "first", "synthesizing", "again"),
      phased,
    );

    const withEvent = appendDeploymentEvent(
      phased,
      "first",
      "warn",
      "Authorization: Bearer super-secret-token",
      "event-at",
    );
    record = withEvent.records.get("first");
    if (record === undefined) {
      return;
    }
    const lastEvent = record.events.at(-1);
    assert.strictEqual(lastEvent?.level, "warn");
    assert.notInclude(lastEvent?.message ?? "", "super-secret-token");
    assert.include(lastEvent?.message ?? "", "REDACTED");

    const reveal: RevealResolution = {
      slot: { kind: "available", password: "secret-password" },
      eventLevel: "info",
      eventMessage:
        "One-time password reveal is available for this deployment.",
    };
    const finished = finishDeploymentSuccess(withEvent, "first", {
      outputs,
      reveal,
      finishedAt: "finished-at",
      succeededTimestamp: "success-at",
      revealTimestamp: "reveal-at",
    });
    record = finished.records.get("first");
    if (record === undefined) {
      return;
    }
    assert.strictEqual(finished.active, null);
    assert.strictEqual(record.status, "succeeded");
    assert.deepStrictEqual(record.outputs, outputs);
    assert.strictEqual(record.finishedAt, "finished-at");
    assert.deepStrictEqual(record.revealSlot, reveal.slot);
    assert.strictEqual(record.events.at(-2)?.message, "Deployment succeeded");
    assert.strictEqual(record.events.at(-1)?.message, reveal.eventMessage);
    assert.strictEqual(snapshotOf(record).passwordReveal.available, true);
    assert.notInclude(JSON.stringify(snapshotOf(record)), "secret-password");

    assert.strictEqual(
      finishDeploymentSuccess(finished, "first", {
        outputs,
        reveal,
        finishedAt: "later",
        succeededTimestamp: "later",
        revealTimestamp: "later",
      }),
      finished,
    );
    assert.strictEqual(
      appendDeploymentEvent(finished, "first", "info", "ignored", "later"),
      finished,
    );
    assert.strictEqual(
      updateDeploymentPhase(finished, "first", "deploying", "later"),
      finished,
    );
  });

  it("finishes failures with error payload, resets reveal, and ignores terminal records", () => {
    const state = queuedState("first");
    const failed = finishDeploymentFailure(state, "first", {
      error: { message: "Synthesis failed", kind: "synth" },
      finishedAt: "finished-at",
      timestamp: "event-at",
    });
    const record = failed.records.get("first");
    if (record === undefined) {
      return;
    }
    assert.strictEqual(failed.active, null);
    assert.strictEqual(record.status, "failed");
    assert.deepStrictEqual(record.error, {
      message: "Synthesis failed",
      kind: "synth",
    });
    assert.deepStrictEqual(record.revealSlot, InitialRevealSlot);
    assert.strictEqual(record.events.at(-1)?.level, "error");
    assert.strictEqual(record.events.at(-1)?.message, "Synthesis failed");
    assert.strictEqual(
      finishDeploymentFailure(failed, "first", {
        error: { message: "again" },
        finishedAt: "later",
        timestamp: "later",
      }),
      failed,
    );
  });

  it("decides deletion conflicts and starts deleting with an active lock", () => {
    const base = stateWith([
      recordOf("running", 0, { status: "running", finishedAt: null }),
      recordOf("deleting", 1, {
        deletion: {
          state: "deleting",
          startedAt: "start",
          finishedAt: null,
        },
      }),
      recordOf("deleted", 2, {
        deletion: {
          state: "deleted",
          startedAt: "start",
          finishedAt: "finish",
        },
      }),
      recordOf("ready", 3),
    ]);
    const timing = { startedAt: "start", timestamp: "event" };

    assert.strictEqual(
      deleteDeployment(base, "missing", timing).outcome,
      "missing",
    );
    const notDeletable = deleteDeployment(base, "running", timing);
    assert.strictEqual(notDeletable.outcome, "conflict");
    if (notDeletable.outcome === "conflict") {
      assert.strictEqual(
        notDeletable.decision.conflictKind,
        "deployment_not_deletable",
      );
    }
    const inProgress = deleteDeployment(base, "deleting", timing);
    assert.strictEqual(inProgress.outcome, "conflict");
    if (inProgress.outcome === "conflict") {
      assert.strictEqual(
        inProgress.decision.conflictKind,
        "deletion_in_progress",
      );
    }
    const alreadyDeleted = deleteDeployment(base, "deleted", timing);
    assert.strictEqual(alreadyDeleted.outcome, "conflict");
    if (alreadyDeleted.outcome === "conflict") {
      assert.strictEqual(
        alreadyDeleted.decision.conflictKind,
        "already_deleted",
      );
    }

    const locked = stateWith([recordOf("first", 0), recordOf("ready", 1)], {
      kind: "deletion",
      id: "first",
    });
    const activeConflict = deleteDeployment(locked, "ready", timing);
    assert.strictEqual(activeConflict.outcome, "conflict");
    if (activeConflict.outcome === "conflict") {
      assert.strictEqual(
        activeConflict.decision.conflictKind,
        "active_operation",
      );
      assert.strictEqual(
        activeConflict.decision.message,
        "Another deployment or deletion is active. Wait for it to finish, then retry deletion.",
      );
    }

    const started = deleteDeployment(base, "ready", timing);
    assert.strictEqual(started.outcome, "started");
    if (started.outcome !== "started") {
      return;
    }
    const record = started.state.records.get("ready");
    if (record === undefined) {
      return;
    }
    assert.deepStrictEqual(started.state.active, {
      kind: "deletion",
      id: "ready",
    });
    assert.strictEqual(started.identity.id, "ready");
    assert.deepStrictEqual(started.target, {
      region: "eu-west-2",
      profile: "dev",
    });
    assert.deepStrictEqual(record.deletion, {
      state: "deleting",
      startedAt: "start",
      finishedAt: null,
    });
    assert.strictEqual(record.events.at(-1)?.message, "Deletion started");
    assert.deepStrictEqual(record, started.record);
  });

  it("finishes deletions as deleted or failed and releases the active lock", () => {
    const deletingState = (): RegistryState =>
      stateWith(
        [
          recordOf("id", 0, {
            status: "failed",
            deletion: {
              state: "deleting",
              startedAt: "start",
              finishedAt: null,
            },
          }),
        ],
        { kind: "deletion", id: "id" },
      );

    const deleted = finishDeploymentDeletion(deletingState(), "id", {
      outcome: { ok: true },
      finishedAt: "finish",
      timestamp: "event",
    });
    const deletedRecord = deleted.records.get("id");
    if (deletedRecord !== undefined) {
      assert.deepStrictEqual(deletedRecord.deletion, {
        state: "deleted",
        startedAt: "start",
        finishedAt: "finish",
      });
      assert.strictEqual(
        deletedRecord.events.at(-1)?.message,
        "Deletion completed",
      );
      assert.strictEqual(snapshotOf(deletedRecord).deletion.state, "deleted");
    }
    assert.strictEqual(deleted.active, null);
    assert.deepStrictEqual(listSummaries(deleted), []);

    const failed = finishDeploymentDeletion(deletingState(), "id", {
      outcome: {
        ok: false,
        error: { message: "Delete denied", kind: "delete" },
      },
      finishedAt: "finish",
      timestamp: "event",
    });
    const failedRecord = failed.records.get("id");
    if (failedRecord !== undefined) {
      assert.deepStrictEqual(failedRecord.deletion, {
        state: "failed",
        startedAt: "start",
        finishedAt: "finish",
        error: { message: "Delete denied", kind: "delete" },
      });
      assert.strictEqual(
        failedRecord.events.at(-1)?.message,
        "Deletion failed: Delete denied",
      );
    }
    assert.strictEqual(failed.active, null);
    assert.strictEqual(
      finishDeploymentDeletion(failed, "id", {
        outcome: { ok: true },
        finishedAt: "later",
        timestamp: "later",
      }),
      failed,
    );
  });

  it("consumes a reveal slot atomically and keeps unavailable slots unchanged", () => {
    const available = stateWith([
      recordOf("id", 0, {
        status: "succeeded",
        revealSlot: { kind: "available", password: "secret" },
      }),
    ]);
    const first = revealDeploymentPassword(available, "id");
    assert.deepStrictEqual(first.outcome, {
      kind: "revealed",
      password: "secret",
    });
    assert.deepStrictEqual(first.state.records.get("id")?.revealSlot, {
      kind: "revealed",
    });
    const snapshot = snapshotOf(
      first.state.records.get("id") ?? recordOf("id", 0),
    );
    assert.deepStrictEqual(snapshot.passwordReveal, {
      available: false,
      reason: "already_revealed",
    });

    const second = revealDeploymentPassword(first.state, "id");
    assert.deepStrictEqual(second.outcome, {
      kind: "unavailable",
      reason: "already_revealed",
    });
    assert.strictEqual(second.state, first.state);

    const missing = revealDeploymentPassword(available, "missing");
    assert.deepStrictEqual(missing.outcome, { kind: "missing" });
    assert.strictEqual(missing.state, available);
  });

  it("truncates event history and preserves sequence and sanitization", () => {
    let record = recordOf("id", 0, { status: "running" });
    for (let index = 0; index < MaxDeploymentEvents + 5; index += 1) {
      record = appendEvent(record, "info", "event " + index, "at-" + index);
    }
    assert.strictEqual(record.truncated, true);
    assert.strictEqual(record.lastSeq, MaxDeploymentEvents + 5);
    assert.strictEqual(record.events.length, MaxDeploymentEvents);
    assert.strictEqual(record.events[0]?.seq, 6);
    assert.strictEqual(record.events.at(-1)?.seq, MaxDeploymentEvents + 5);

    const sanitized = appendEvent(
      recordOf("sanitized", 1),
      "info",
      "x".repeat(5000),
      "timestamp",
    );
    const message = sanitized.events[0]?.message ?? "";
    assert.isAtMost(new TextEncoder().encode(message).length, 4096);
    assert.isAbove(message.length, 0);
  });

  it("applies independent finished and tombstone retention limits", () => {
    const finished = Array.from(
      { length: FinishedRetentionLimit + 2 },
      (_, index) => recordOf("finished-" + index, index),
    );
    const tombstones = Array.from(
      { length: DeletedTombstoneRetentionLimit + 2 },
      (_, index) =>
        recordOf("tombstone-" + index, index + 100, {
          deletion: {
            state: "deleted",
            startedAt: "start",
            finishedAt: "finish",
          },
        }),
    );
    const active = recordOf("active", 999, {
      status: "running",
      phase: "deploying",
      finishedAt: null,
    });
    const state = stateWith([...finished, ...tombstones, active], {
      kind: "deployment",
      id: "active",
    });
    const pruned = pruneFinished(state.records, "active");
    assert.strictEqual(pruned.has("active"), true);
    assert.strictEqual(
      [...pruned.values()].filter(
        (record) =>
          record.status === "succeeded" && record.deletion.state !== "deleted",
      ).length,
      FinishedRetentionLimit,
    );
    assert.strictEqual(
      [...pruned.values()].filter(
        (record) => record.deletion.state === "deleted",
      ).length,
      DeletedTombstoneRetentionLimit,
    );
    assert.strictEqual(pruned.has("finished-0"), false);
    assert.strictEqual(pruned.has("finished-1"), false);
    assert.strictEqual(pruned.has("finished-2"), true);
    assert.strictEqual(pruned.has("tombstone-0"), false);
    assert.strictEqual(pruned.has("tombstone-1"), false);
    assert.strictEqual(pruned.has("tombstone-2"), true);
    assert.strictEqual(
      pruneFinished(new Map([["small", recordOf("small", 0)]]), null).size,
      1,
    );
  });

  it("projects summaries newest first and snapshots after a cursor", () => {
    const events = [
      {
        seq: 1,
        timestamp: "t1",
        level: "info" as const,
        message: "one",
      },
      {
        seq: 2,
        timestamp: "t2",
        level: "warn" as const,
        message: "two",
      },
    ];
    const first = recordOf("first", 0, {
      status: "failed",
      phase: "synthesizing",
      error: { message: "boom", kind: "synth" },
      events,
      lastSeq: 2,
    });
    const second = recordOf("second", 1, {
      status: "succeeded",
      outputs,
      events,
      lastSeq: 2,
      deletion: {
        state: "failed",
        startedAt: "start",
        finishedAt: "finish",
        error: { message: "delete failed", kind: "delete" },
      },
    });
    const deleted = recordOf("deleted", 2, {
      deletion: {
        state: "deleted",
        startedAt: "start",
        finishedAt: "finish",
      },
    });
    const state = stateWith([first, second, deleted]);

    const summaries = listSummaries(state);
    assert.deepStrictEqual(
      summaries.map((summary) => summary.id),
      ["second", "first"],
    );
    assert.isUndefined(Reflect.get(summaries[0], "events"));
    assert.isUndefined(Reflect.get(summaries[0], "outputs"));
    assert.isUndefined(Reflect.get(summaries[0], "error"));
    assert.isUndefined(Reflect.get(summaries[0], "passwordReveal"));

    const firstSnapshot = snapshotOf(first);
    assert.deepStrictEqual(
      firstSnapshot.events.map((event) => event.seq),
      [1, 2],
    );
    assert.deepStrictEqual(firstSnapshot.error, {
      message: "boom",
      kind: "synth",
    });
    assert.isUndefined(firstSnapshot.outputs);

    const cursor = snapshotOf(first, 1);
    assert.deepStrictEqual(
      cursor.events.map((event) => event.seq),
      [2],
    );
    assert.strictEqual(cursor.lastSeq, 2);
    assert.strictEqual(cursor.truncated, false);

    const secondSnapshot = snapshotOf(second, 2);
    assert.deepStrictEqual(secondSnapshot.events, []);
    assert.deepStrictEqual(secondSnapshot.outputs, outputs);
    assert.strictEqual(secondSnapshot.passwordReveal.available, false);
    assert.deepStrictEqual(secondSnapshot.deletion, {
      state: "failed",
      startedAt: "start",
      finishedAt: "finish",
      error: { message: "delete failed", kind: "delete" },
    });
  });
});
