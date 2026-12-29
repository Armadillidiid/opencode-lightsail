import { assert, describe, it } from "@effect/vitest";
import type { DeploymentEvent } from "@opencode-bazook/contracts";
import { createDeploymentIdentity } from "../src/deployments/identity.ts";
import {
  NoDeletion,
  type DeploymentRecord,
} from "../src/deployments/registry.ts";
import { baseRecordView, snapshotOf } from "../src/deployments/snapshots.ts";

const deploymentId = "123e4567-e89b-12d3-a456-426614174000";

const event = (seq: number, message: string): DeploymentEvent => ({
  seq,
  timestamp: "2026-01-01T00:00:00.000Z",
  level: "info",
  message,
});

const makeRecord = (
  overrides: Partial<DeploymentRecord> = {},
): DeploymentRecord => ({
  identity: createDeploymentIdentity(deploymentId),
  target: { region: "us-east-1", profile: "dev" },
  status: "succeeded",
  phase: "finalizing",
  createdAt: "2026-01-01T00:00:00.000Z",
  startedAt: "2026-01-01T00:00:01.000Z",
  finishedAt: "2026-01-01T00:00:02.000Z",
  events: [],
  lastSeq: 0,
  truncated: false,
  order: 0,
  deletion: NoDeletion,
  revealSlot: { kind: "unavailable", reason: "not_succeeded" },
  ...overrides,
});

describe("Deployment snapshot projections", () => {
  it("projects summaries without events, outputs, target, or reveal secrets", () => {
    const record = makeRecord({
      events: [event(1, "done")],
      lastSeq: 1,
      outputs: {
        PublicIp: "203.0.113.10",
        BucketName: "bucket",
        Hostname: "opencode.example.com",
        InstanceName: "opencode-bazook",
        OpenCodeUrl: "https://opencode.example.com",
      },
      revealSlot: { kind: "available", password: "hunter2" },
    });
    const summary = baseRecordView(record);
    assert.strictEqual(summary.id, deploymentId);
    assert.strictEqual(summary.stackId, record.identity.stackId);
    assert.isUndefined(Reflect.get(summary, "events"));
    assert.isUndefined(Reflect.get(summary, "outputs"));
    assert.isUndefined(Reflect.get(summary, "target"));
    assert.notInclude(JSON.stringify(summary), "hunter2");
    assert.notInclude(JSON.stringify(summary), "us-east-1");
  });

  it("filters snapshots by afterSeq and projects non-secret reveal state", () => {
    const record = makeRecord({
      events: [event(1, "first"), event(2, "second")],
      lastSeq: 2,
      revealSlot: { kind: "available", password: "hunter2" },
    });
    const snapshot = snapshotOf(record, 1);
    assert.deepStrictEqual(
      snapshot.events.map((item) => item.seq),
      [2],
    );
    assert.strictEqual(snapshot.lastSeq, 2);
    assert.deepStrictEqual(snapshot.passwordReveal, { available: true });
    assert.notInclude(JSON.stringify(snapshot), "hunter2");
    assert.isUndefined(Reflect.get(snapshot, "target"));
  });
});
