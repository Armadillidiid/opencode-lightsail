import { describe, expect, it } from "vitest";
import { Schema } from "effect";
import {
  Api,
  ConnectorConflict,
  ConnectorNotFound,
  ConnectorPasswordRevealUnavailable,
  DeploymentDeletion,
  DeploymentDeletionState,
  DeploymentOutputs,
  DeploymentPasswordReveal,
  DeploymentPasswordRevealResponse,
  DeploymentQuery,
  DeploymentRequest,
  DeploymentSnapshot,
  DeploymentStatus,
  DeploymentSummary,
  RevealDeploymentPasswordSuccess,
} from "../src/index.ts";

describe("deployment contracts", () => {
  it("decodes an empty request without a stackId field", () => {
    expect(Schema.decodeUnknownSync(DeploymentRequest)({})).toEqual({});
    expect(Schema.decodeUnknownSync(DeploymentRequest)({})).not.toHaveProperty(
      "stackId",
    );
  });

  it("decodes all optional request fields and rejects invalid values", () => {
    const request = {
      hostname: "opencode.example.com",
      instanceName: "opencode-bazook",
      instanceType: "t3.medium",
      opencodeVersion: "2.6.4",
      dnsMode: "route53",
      hostedZoneId: "Z1234567890ABC",
      tlsMode: "auto",
      recordName: "record.example.com",
      bucketName: "bazook-bucket",
      backupRetentionDays: 30,
      exposure: "tailscale",
      tailscaleHostname: "box.tail1234.ts.net",
      tailscaleAccess: "serve",
      tailscaleHttpsPort: 8443,
      tailscaleAuthKeyParameterName: "/opencode-bazook/box/auth",
      subnetId: "subnet-0123456789abcdef0",
      region: "eu-west-2",
    };
    expect(Schema.decodeUnknownSync(DeploymentRequest)(request)).toEqual(
      request,
    );

    expect(() =>
      Schema.decodeUnknownSync(DeploymentRequest)({ exposure: "invalid" }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(DeploymentRequest)({ backupRetentionDays: 0 }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(DeploymentRequest)({ region: "not-a-region" }),
    ).toThrow();
  });

  it("accepts numeric strings for integer fields like infra config", () => {
    expect(
      Schema.decodeUnknownSync(DeploymentRequest)({
        backupRetentionDays: "30",
        tailscaleHttpsPort: "443",
      }),
    ).toEqual({
      backupRetentionDays: 30,
      tailscaleHttpsPort: 443,
    });
    expect(
      Schema.decodeUnknownSync(DeploymentRequest)({
        backupRetentionDays: 30,
        tailscaleHttpsPort: 8443,
      }),
    ).toEqual({
      backupRetentionDays: 30,
      tailscaleHttpsPort: 8443,
    });
    for (const invalid of [
      { backupRetentionDays: "0" },
      { backupRetentionDays: "3651" },
      { backupRetentionDays: "1.5" },
      { backupRetentionDays: " 30" },
      { tailscaleHttpsPort: "444" },
      { tailscaleHttpsPort: "443.0" },
    ]) {
      expect(() =>
        Schema.decodeUnknownSync(DeploymentRequest)(invalid),
      ).toThrow();
    }
  });

  it("rejects unknown request keys when strict parsing is requested", () => {
    expect(() =>
      Schema.decodeUnknownSync(DeploymentRequest, {
        onExcessProperty: "error",
      })({ secretAccessKey: "nope" }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(DeploymentRequest, {
        onExcessProperty: "error",
      })({ stackId: "OpenCodeBazook" }),
    ).toThrow();
  });

  it("models terminal snapshots with outputs or errors", () => {
    const outputs = {
      PublicIp: "203.0.113.10",
      BucketName: "opencode-bazook-123456789012",
      Hostname: "opencode.example.com",
      InstanceName: "opencode-bazook",
      OpenCodeUrl: "https://opencode.example.com",
    };
    expect(Schema.decodeUnknownSync(DeploymentOutputs)(outputs)).toEqual(
      outputs,
    );
    expect(
      Schema.decodeUnknownSync(DeploymentOutputs)({
        ...outputs,
        PublicIp: "",
      }),
    ).toEqual({ ...outputs, PublicIp: "" });
    expect(
      Schema.decodeUnknownSync(DeploymentSnapshot)({
        id: "123e4567-e89b-12d3-a456-426614174000",
        stackId: "OpenCodeBazook-123e4567-e89b-12d3-a456-426614174000",
        status: "succeeded",
        phase: "finalizing",
        createdAt: "2026-01-01T00:00:00.000Z",
        startedAt: "2026-01-01T00:00:01.000Z",
        finishedAt: "2026-01-01T00:00:02.000Z",
        lastSeq: 3,
        truncated: false,
        events: [
          {
            seq: 1,
            timestamp: "2026-01-01T00:00:01.000Z",
            level: "info",
            message: "started",
          },
        ],
        outputs,
        passwordReveal: { available: true },
        deletion: {
          state: "none",
          startedAt: null,
          finishedAt: null,
        },
      }),
    ).toMatchObject({
      status: "succeeded",
      outputs,
      passwordReveal: { available: true },
    });
    expect(
      Schema.decodeUnknownSync(DeploymentSnapshot)({
        id: "123e4567-e89b-12d3-a456-426614174000",
        stackId: "OpenCodeBazook-123e4567-e89b-12d3-a456-426614174000",
        status: "failed",
        phase: "deploying",
        createdAt: "2026-01-01T00:00:00.000Z",
        startedAt: "2026-01-01T00:00:01.000Z",
        finishedAt: "2026-01-01T00:00:02.000Z",
        lastSeq: 0,
        truncated: false,
        events: [],
        error: { message: "deploy failed", kind: "deploy" },
        passwordReveal: { available: false, reason: "not_succeeded" },
        deletion: {
          state: "none",
          startedAt: null,
          finishedAt: null,
        },
      }),
    ).toMatchObject({
      status: "failed",
      error: { message: "deploy failed" },
      passwordReveal: { available: false, reason: "not_succeeded" },
    });
  });

  it("exposes 404 and 409 typed errors and deployment endpoints", () => {
    expect(new ConnectorNotFound({ message: "missing" })._tag).toBe(
      "ConnectorNotFound",
    );
    expect(new ConnectorConflict({ message: "busy" })._tag).toBe(
      "ConnectorConflict",
    );
    const unavailable = new ConnectorPasswordRevealUnavailable({
      message: "reveal unavailable",
      reason: "already_revealed",
    });
    expect(unavailable._tag).toBe("ConnectorPasswordRevealUnavailable");
    expect(unavailable.reason).toBe("already_revealed");
    const endpoints = Api.groups.connector.endpoints;
    const create = endpoints.createDeployment;
    expect(create.path).toBe("/deployments");
    expect(create.method).toBe("POST");
    const success = [...create.success][0];
    expect(success.ast.annotations?.identifier).toBe(
      "Connector.DeploymentCreated",
    );
    const get = endpoints.getDeployment;
    expect(get.path).toBe("/deployments/:id");
    expect(get.method).toBe("GET");
    expect(get.query).toBeDefined();
    const list = endpoints.listDeployments;
    expect(list.path).toBe("/deployments");
    expect(list.method).toBe("GET");
    expect([...list.success]).toHaveLength(1);
    const reveal = endpoints.revealDeploymentPassword;
    expect(reveal.path).toBe("/deployments/:id/password/reveal");
    expect(reveal.method).toBe("POST");
    expect(
      [...reveal.error].map((schema) => schema.ast.annotations?.identifier),
    ).toEqual([
      "ConnectorUnauthorized",
      "ConnectorForbidden",
      "ConnectorNotFound",
      "ConnectorPasswordRevealUnavailable",
    ]);
    expect(DeploymentStatus.literals).toEqual([
      "queued",
      "running",
      "succeeded",
      "failed",
    ]);
  });

  it("validates non-negative integer afterSeq query cursors", () => {
    expect(Schema.decodeUnknownSync(DeploymentQuery)({})).toEqual({});
    expect(Schema.decodeUnknownSync(DeploymentQuery)({ afterSeq: 0 })).toEqual({
      afterSeq: 0,
    });
    expect(
      Schema.decodeUnknownSync(DeploymentQuery)({ afterSeq: 1_000 }),
    ).toEqual({ afterSeq: 1_000 });
    expect(() =>
      Schema.decodeUnknownSync(DeploymentQuery)({ afterSeq: -1 }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(DeploymentQuery)({ afterSeq: 1.5 }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(DeploymentQuery)({ afterSeq: Number.NaN }),
    ).toThrow();
  });

  it("models non-secret password reveal state and the reveal response", () => {
    expect(
      Schema.decodeUnknownSync(DeploymentPasswordReveal)({
        available: true,
      }),
    ).toEqual({ available: true });
    for (const reason of [
      "not_succeeded",
      "existing_parameter",
      "permission_denied",
      "unavailable",
      "already_revealed",
    ]) {
      expect(
        Schema.decodeUnknownSync(DeploymentPasswordReveal)({
          available: false,
          reason,
        }),
      ).toEqual({ available: false, reason });
    }
    expect(() =>
      Schema.decodeUnknownSync(DeploymentPasswordReveal)({
        available: false,
        reason: "other",
      }),
    ).toThrow();
    expect(
      Schema.decodeUnknownSync(DeploymentPasswordRevealResponse)({
        password: "generated-secret",
      }),
    ).toEqual({ password: "generated-secret" });
    expect(
      Schema.decodeUnknownSync(RevealDeploymentPasswordSuccess.headers)({
        "cache-control": "no-store",
      }),
    ).toEqual({ "cache-control": "no-store" });
  });

  it("models deployment summaries without events or outputs", () => {
    const summary = Schema.decodeUnknownSync(DeploymentSummary)({
      id: "123e4567-e89b-12d3-a456-426614174000",
      stackId: "OpenCodeBazook-123e4567-e89b-12d3-a456-426614174000",
      status: "queued",
      phase: "queued",
      createdAt: "2026-01-01T00:00:00.000Z",
      startedAt: null,
      finishedAt: null,
      lastSeq: 1,
      truncated: false,
      deletion: {
        state: "none",
        startedAt: null,
        finishedAt: null,
      },
    });
    expect(summary).not.toHaveProperty("events");
    expect(summary).not.toHaveProperty("outputs");
  });
  it("models separate deletion lifecycle state with timestamps and sanitized error", () => {
    expect(DeploymentDeletionState.literals).toEqual([
      "none",
      "deleting",
      "deleted",
      "failed",
    ]);
    expect(
      Schema.decodeUnknownSync(DeploymentDeletion)({
        state: "none",
        startedAt: null,
        finishedAt: null,
      }),
    ).toEqual({
      state: "none",
      startedAt: null,
      finishedAt: null,
    });
    const deleting = Schema.decodeUnknownSync(DeploymentDeletion)({
      state: "deleting",
      startedAt: "2026-01-01T00:00:03.000Z",
      finishedAt: null,
    });
    expect(deleting.state).toBe("deleting");
    const failed = Schema.decodeUnknownSync(DeploymentDeletion)({
      state: "failed",
      startedAt: "2026-01-01T00:00:03.000Z",
      finishedAt: "2026-01-01T00:00:04.000Z",
      error: { message: "Stack deletion failed: denied", kind: "delete" },
    });
    expect(failed).toMatchObject({
      state: "failed",
      error: { message: "Stack deletion failed: denied", kind: "delete" },
    });
    expect(
      Schema.decodeUnknownSync(DeploymentDeletion)({
        state: "deleted",
        startedAt: "2026-01-01T00:00:03.000Z",
        finishedAt: "2026-01-01T00:00:04.000Z",
      }),
    ).toMatchObject({ state: "deleted" });
    for (const invalid of [
      { state: "pending", startedAt: null, finishedAt: null },
      {
        state: "none",
        startedAt: "2026-01-01T00:00:03.000Z",
        finishedAt: null,
      },
      { state: "deleting", startedAt: null, finishedAt: null },
      {
        state: "deleting",
        startedAt: "2026-01-01T00:00:03.000Z",
        finishedAt: "2026-01-01T00:00:04.000Z",
      },
      {
        state: "deleted",
        startedAt: "2026-01-01T00:00:03.000Z",
        finishedAt: null,
      },
      {
        state: "failed",
        startedAt: "2026-01-01T00:00:03.000Z",
        finishedAt: "2026-01-01T00:00:04.000Z",
      },
      {
        state: "failed",
        startedAt: "2026-01-01T00:00:03.000Z",
        finishedAt: null,
        error: { message: "failed" },
      },
    ]) {
      expect(() =>
        Schema.decodeUnknownSync(DeploymentDeletion)(invalid),
      ).toThrow();
    }
  });

  it("declares DELETE /deployments/:id returning 202 and typed conflicts", () => {
    const endpoint = Api.groups.connector.endpoints.deleteDeployment;
    expect(endpoint.path).toBe("/deployments/:id");
    expect(endpoint.method).toBe("DELETE");
    expect(
      [...endpoint.error].map((schema) => schema.ast.annotations?.identifier),
    ).toEqual([
      "ConnectorUnauthorized",
      "ConnectorForbidden",
      "ConnectorNotFound",
      "ConnectorConflict",
    ]);
    const [success] = [...endpoint.success];
    expect(success.ast.annotations?.identifier).toBe(
      "Connector.DeploymentSnapshot",
    );
  });
});
