import { describe, expect, it } from "vitest";
import type {
  ConnectorHealthState,
  ConnectorState,
} from "#/lib/connector-state.ts";
import {
  ConnectorMonitorIntervalMs,
  connectorStatePort,
  healthProbePort,
  monitorRevalidateArg,
  retryRevalidateArg,
  shouldAutoRetry,
  shouldMonitorConnection,
  shouldProbeHealth,
  shouldResetRetryAttempts,
  visibleHealthState,
} from "./connector-policy.ts";

const descriptor = { name: "bazook", version: "1.2.3" };

describe("retry policy", () => {
  it("auto-retries only retryable connector states", () => {
    expect(
      shouldAutoRetry({
        status: "unreachable",
        port: 48456,
        reason: "unreachable",
      }),
    ).toBe(true);
    expect(
      shouldAutoRetry({
        status: "connection-lost",
        port: 48456,
        descriptor,
      }),
    ).toBe(true);
    expect(shouldAutoRetry({ status: "protocol-error", port: 48456 })).toBe(
      true,
    );
    expect(shouldAutoRetry({ status: "connecting", port: 48456 })).toBe(false);
    expect(shouldAutoRetry({ status: "initializing" })).toBe(false);
    expect(
      shouldAutoRetry({ status: "connected", port: 48456, descriptor }),
    ).toBe(false);
    expect(shouldAutoRetry({ status: "invalid-token", port: 48456 })).toBe(
      false,
    );
    expect(shouldAutoRetry({ status: "forbidden", port: 48456 })).toBe(false);
    expect(shouldAutoRetry({ status: "disconnected" })).toBe(false);
  });

  it("preserves the connection-lost snapshot but not for cold failures", () => {
    expect(
      retryRevalidateArg({
        status: "connection-lost",
        port: 48456,
        descriptor,
      }),
    ).toEqual({ descriptor, port: 48456 });
    expect(
      retryRevalidateArg({
        status: "unreachable",
        port: 48456,
        reason: "unreachable",
      }),
    ).toBeNull();
    expect(
      retryRevalidateArg({ status: "protocol-error", port: 48456 }),
    ).toBeNull();
    expect(
      retryRevalidateArg({ status: "connected", port: 48456, descriptor }),
    ).toBeNull();
  });
});

describe("connection monitoring policy", () => {
  it("monitors only a connected session and preserves its snapshot", () => {
    const connected: ConnectorState = {
      status: "connected",
      port: 48456,
      descriptor,
    };
    expect(ConnectorMonitorIntervalMs).toBeGreaterThan(0);
    expect(shouldMonitorConnection(connected)).toBe(true);
    expect(monitorRevalidateArg(connected)).toEqual({
      descriptor,
      port: 48456,
    });
    expect(shouldMonitorConnection({ status: "initializing" })).toBe(false);
    expect(shouldMonitorConnection({ status: "disconnected" })).toBe(false);
    expect(
      shouldMonitorConnection({
        status: "connection-lost",
        port: 48456,
        descriptor,
      }),
    ).toBe(false);
    expect(
      monitorRevalidateArg({
        status: "connection-lost",
        port: 48456,
        descriptor,
      }),
    ).toBeUndefined();
    expect(
      monitorRevalidateArg({
        status: "unreachable",
        port: 48456,
        reason: "unreachable",
      }),
    ).toBeUndefined();
  });
});

describe("health probe policy", () => {
  it("probes when no usable session is known and only for a valid port", () => {
    expect(shouldProbeHealth({ status: "disconnected" })).toBe(true);
    expect(shouldProbeHealth({ status: "invalid-token", port: 48456 })).toBe(
      true,
    );
    expect(shouldProbeHealth({ status: "forbidden", port: 48456 })).toBe(true);
    expect(shouldProbeHealth({ status: "initializing" })).toBe(false);
    expect(shouldProbeHealth({ status: "connecting", port: 48456 })).toBe(
      false,
    );
    expect(
      shouldProbeHealth({ status: "connected", port: 48456, descriptor }),
    ).toBe(false);
    expect(
      shouldProbeHealth({
        status: "unreachable",
        port: 48456,
        reason: "unreachable",
      }),
    ).toBe(false);
    expect(
      shouldProbeHealth({
        status: "connection-lost",
        port: 48456,
        descriptor,
      }),
    ).toBe(false);
    expect(shouldProbeHealth({ status: "protocol-error", port: 48456 })).toBe(
      false,
    );
    expect(healthProbePort({ status: "disconnected" }, 48456)).toBe(48456);
    expect(
      healthProbePort({ status: "disconnected" }, undefined),
    ).toBeUndefined();
    expect(healthProbePort({ status: "disconnected" }, 0)).toBeUndefined();
    expect(
      healthProbePort({ status: "invalid-token", port: 48456 }, 48457),
    ).toBe(48457);
    expect(healthProbePort({ status: "forbidden", port: 48456 }, 48456)).toBe(
      48456,
    );
    expect(
      healthProbePort({ status: "forbidden", port: 48456 }, undefined),
    ).toBeUndefined();
    expect(
      healthProbePort({ status: "connected", port: 48456, descriptor }, 48456),
    ).toBeUndefined();
    expect(
      healthProbePort(
        { status: "unreachable", port: 48456, reason: "unreachable" },
        48456,
      ),
    ).toBeUndefined();
  });

  it("hides stale health results from another port", () => {
    const detected: ConnectorHealthState = { status: "detected", port: 48456 };
    expect(visibleHealthState(detected, 48456)).toBe(detected);
    expect(visibleHealthState(detected, 48457)).toEqual({
      status: "checking",
      port: 48457,
    });
    expect(visibleHealthState(detected, undefined)).toEqual({ status: "idle" });
  });
});

describe("retry attempt reset policy", () => {
  it("keeps attempts across connecting states on the same port", () => {
    const unreachable: ConnectorState = {
      status: "unreachable",
      port: 48456,
      reason: "unreachable",
    };
    expect(shouldResetRetryAttempts(48456, unreachable)).toBe(false);
    expect(
      shouldResetRetryAttempts(48456, { status: "connecting", port: 48456 }),
    ).toBe(false);
    expect(shouldResetRetryAttempts(48456, { status: "initializing" })).toBe(
      false,
    );
  });

  it("resets attempts on port change or leaving the retry cycle", () => {
    expect(
      shouldResetRetryAttempts(48456, {
        status: "unreachable",
        port: 48457,
        reason: "unreachable",
      }),
    ).toBe(true);
    expect(
      shouldResetRetryAttempts(48456, {
        status: "connected",
        port: 48456,
        descriptor,
      }),
    ).toBe(true);
    expect(
      shouldResetRetryAttempts(48456, { status: "invalid-token", port: 48456 }),
    ).toBe(true);
    expect(shouldResetRetryAttempts(48456, { status: "disconnected" })).toBe(
      true,
    );
    expect(
      shouldResetRetryAttempts(48456, { status: "forbidden", port: 48456 }),
    ).toBe(true);
  });

  it("exposes the port associated with connector states", () => {
    expect(connectorStatePort({ status: "initializing" })).toBeUndefined();
    expect(connectorStatePort({ status: "disconnected" })).toBeUndefined();
    expect(connectorStatePort({ status: "connecting", port: 5000 })).toBe(5000);
    expect(
      connectorStatePort({ status: "connection-lost", port: 5000, descriptor }),
    ).toBe(5000);
    expect(
      connectorStatePort({ status: "connected", port: 5000, descriptor }),
    ).toBe(5000);
    expect(
      connectorStatePort({
        status: "unreachable",
        port: 5000,
        reason: "timeout",
      }),
    ).toBe(5000);
    expect(connectorStatePort({ status: "invalid-token", port: 5000 })).toBe(
      5000,
    );
    expect(connectorStatePort({ status: "forbidden", port: 5000 })).toBe(5000);
    expect(connectorStatePort({ status: "protocol-error", port: 5000 })).toBe(
      5000,
    );
  });
});
