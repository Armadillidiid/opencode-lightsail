import { describe, expect, it } from "vitest";
import { Schema } from "effect";
import {
  Api,
  ConnectorConflict,
  ConnectorNotFound,
  DeploymentOutputs,
  DeploymentQuery,
  DeploymentRequest,
  DeploymentSnapshot,
  DeploymentStatus,
  DeploymentSummary,
} from "../src/index.ts";

describe("deployment contracts", () => {
  it("decodes an empty request with the default stackId", () => {
    expect(Schema.decodeUnknownSync(DeploymentRequest)({})).toEqual({
      stackId: "OpenCodeBazook",
    });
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
      stackId: "OpenCodeBazook",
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
      Schema.decodeUnknownSync(DeploymentRequest)({ stackId: "OtherStack" }),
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
      stackId: "OpenCodeBazook",
    });
    expect(
      Schema.decodeUnknownSync(DeploymentRequest)({
        backupRetentionDays: 30,
        tailscaleHttpsPort: 8443,
      }),
    ).toEqual({
      backupRetentionDays: 30,
      tailscaleHttpsPort: 8443,
      stackId: "OpenCodeBazook",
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
        stackId: "OpenCodeBazook",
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
      }),
    ).toMatchObject({ status: "succeeded", outputs });
    expect(
      Schema.decodeUnknownSync(DeploymentSnapshot)({
        id: "123e4567-e89b-12d3-a456-426614174000",
        stackId: "OpenCodeBazook",
        status: "failed",
        phase: "deploying",
        createdAt: "2026-01-01T00:00:00.000Z",
        startedAt: "2026-01-01T00:00:01.000Z",
        finishedAt: "2026-01-01T00:00:02.000Z",
        lastSeq: 0,
        truncated: false,
        events: [],
        error: { message: "deploy failed", kind: "deploy" },
      }),
    ).toMatchObject({ status: "failed", error: { message: "deploy failed" } });
  });

  it("exposes 404 and 409 typed errors and deployment endpoints", () => {
    expect(new ConnectorNotFound({ message: "missing" })._tag).toBe(
      "ConnectorNotFound",
    );
    expect(new ConnectorConflict({ message: "busy" })._tag).toBe(
      "ConnectorConflict",
    );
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

  it("models deployment summaries without events or outputs", () => {
    const summary = Schema.decodeUnknownSync(DeploymentSummary)({
      id: "123e4567-e89b-12d3-a456-426614174000",
      stackId: "OpenCodeBazook",
      status: "queued",
      phase: "queued",
      createdAt: "2026-01-01T00:00:00.000Z",
      startedAt: null,
      finishedAt: null,
      lastSeq: 1,
      truncated: false,
    });
    expect(summary).not.toHaveProperty("events");
    expect(summary).not.toHaveProperty("outputs");
  });
});
