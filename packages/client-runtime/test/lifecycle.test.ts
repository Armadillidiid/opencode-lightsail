import { describe, expect, it } from "vitest";
import {
  ConnectorHealthIntervalMs,
  ConnectorMonitorIntervalMs,
  ConnectorRetryIntervalMs,
  deriveConnectorLifecycle,
  type ConnectorActionKind,
} from "../src/connector/lifecycle.ts";
import type {
  ConnectorHealthState,
  ConnectorState,
} from "../src/connector/session-state.ts";

const descriptor = { name: "bazook", version: "1.2.3" };

const states = {
  initializing: { status: "initializing" },
  connecting: { status: "connecting", port: 48456 },
  connected: { status: "connected", port: 48456, descriptor },
  unreachable: {
    status: "unreachable",
    port: 48456,
    reason: "unreachable",
  },
  invalidToken: { status: "invalid-token", port: 48456 },
  forbidden: { status: "forbidden", port: 48456 },
  protocolError: { status: "protocol-error", port: 48456 },
  connectionLost: {
    status: "connection-lost",
    port: 48456,
    descriptor,
  },
  disconnected: { status: "disconnected" },
  disconnectedNotice: {
    status: "disconnected",
    notice: "malformed-fragment",
  },
} satisfies Record<string, ConnectorState>;

describe("lifecycle intervals", () => {
  it("exposes the retry, health, and monitor intervals", () => {
    expect(ConnectorRetryIntervalMs).toBe(2000);
    expect(ConnectorHealthIntervalMs).toBe(2000);
    expect(ConnectorMonitorIntervalMs).toBe(5000);
  });
});

describe("retry policy", () => {
  it("auto-retries only retryable connector states", () => {
    expect(
      deriveConnectorLifecycle({
        status: "unreachable",
        port: 48456,
        reason: "unreachable",
      }).retry.active,
    ).toBe(true);
    expect(
      deriveConnectorLifecycle({
        status: "connection-lost",
        port: 48456,
        descriptor,
      }).retry.active,
    ).toBe(true);
    expect(
      deriveConnectorLifecycle({ status: "protocol-error", port: 48456 }).retry
        .active,
    ).toBe(true);
    expect(
      deriveConnectorLifecycle({ status: "connecting", port: 48456 }).retry
        .active,
    ).toBe(false);
    expect(
      deriveConnectorLifecycle({ status: "initializing" }).retry.active,
    ).toBe(false);
    expect(
      deriveConnectorLifecycle({ status: "connected", port: 48456, descriptor })
        .retry.active,
    ).toBe(false);
    expect(
      deriveConnectorLifecycle({ status: "invalid-token", port: 48456 }).retry
        .active,
    ).toBe(false);
    expect(
      deriveConnectorLifecycle({ status: "forbidden", port: 48456 }).retry
        .active,
    ).toBe(false);
    expect(
      deriveConnectorLifecycle({ status: "disconnected" }).retry.active,
    ).toBe(false);
  });

  it("preserves the connection-lost snapshot but not for cold failures", () => {
    expect(
      deriveConnectorLifecycle({
        status: "connection-lost",
        port: 48456,
        descriptor,
      }).retry.revalidateArg,
    ).toEqual({ descriptor, port: 48456 });
    expect(
      deriveConnectorLifecycle({
        status: "unreachable",
        port: 48456,
        reason: "unreachable",
      }).retry.revalidateArg,
    ).toBeNull();
    expect(
      deriveConnectorLifecycle({ status: "protocol-error", port: 48456 }).retry
        .revalidateArg,
    ).toBeNull();
    expect(
      deriveConnectorLifecycle({ status: "connected", port: 48456, descriptor })
        .retry.revalidateArg,
    ).toBeNull();
    expect(
      deriveConnectorLifecycle({
        status: "connecting",
        port: 48456,
        previous: { descriptor, port: 48456 },
      }).retry.revalidateArg,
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
    expect(deriveConnectorLifecycle(connected).monitor.revalidateArg).toEqual({
      descriptor,
      port: 48456,
    });
    expect(
      deriveConnectorLifecycle({ status: "initializing" }).monitor
        .revalidateArg,
    ).toBeUndefined();
    expect(
      deriveConnectorLifecycle({ status: "disconnected" }).monitor
        .revalidateArg,
    ).toBeUndefined();
    expect(
      deriveConnectorLifecycle({
        status: "connection-lost",
        port: 48456,
        descriptor,
      }).monitor.revalidateArg,
    ).toBeUndefined();
    expect(
      deriveConnectorLifecycle({
        status: "unreachable",
        port: 48456,
        reason: "unreachable",
      }).monitor.revalidateArg,
    ).toBeUndefined();
    expect(
      deriveConnectorLifecycle({
        status: "connecting",
        port: 48456,
        previous: { descriptor, port: 48456 },
      }).monitor.revalidateArg,
    ).toBeUndefined();
  });
});

describe("health probe policy", () => {
  it("probes when no usable session is known", () => {
    expect(
      deriveConnectorLifecycle({ status: "disconnected" }).health.probes,
    ).toBe(true);
    expect(
      deriveConnectorLifecycle({ status: "invalid-token", port: 48456 }).health
        .probes,
    ).toBe(true);
    expect(
      deriveConnectorLifecycle({ status: "forbidden", port: 48456 }).health
        .probes,
    ).toBe(true);
    expect(
      deriveConnectorLifecycle({ status: "initializing" }).health.probes,
    ).toBe(false);
    expect(
      deriveConnectorLifecycle({ status: "connecting", port: 48456 }).health
        .probes,
    ).toBe(false);
    expect(
      deriveConnectorLifecycle({ status: "connected", port: 48456, descriptor })
        .health.probes,
    ).toBe(false);
    expect(
      deriveConnectorLifecycle({
        status: "unreachable",
        port: 48456,
        reason: "unreachable",
      }).health.probes,
    ).toBe(false);
    expect(
      deriveConnectorLifecycle({
        status: "connection-lost",
        port: 48456,
        descriptor,
      }).health.probes,
    ).toBe(false);
    expect(
      deriveConnectorLifecycle({ status: "protocol-error", port: 48456 }).health
        .probes,
    ).toBe(false);
  });

  it("probes only for a valid configured port", () => {
    expect(
      deriveConnectorLifecycle(
        { status: "disconnected" },
        { healthPort: 48456 },
      ).health.probePort,
    ).toBe(48456);
    expect(
      deriveConnectorLifecycle({ status: "disconnected" }).health.probePort,
    ).toBeUndefined();
    expect(
      deriveConnectorLifecycle({ status: "disconnected" }, { healthPort: 0 })
        .health.probePort,
    ).toBeUndefined();
    expect(
      deriveConnectorLifecycle(
        { status: "disconnected" },
        { healthPort: 70000 },
      ).health.probePort,
    ).toBeUndefined();
    expect(
      deriveConnectorLifecycle(
        { status: "invalid-token", port: 48456 },
        { healthPort: 48457 },
      ).health.probePort,
    ).toBe(48457);
    expect(
      deriveConnectorLifecycle(
        { status: "forbidden", port: 48456 },
        { healthPort: 48456 },
      ).health.probePort,
    ).toBe(48456);
    expect(
      deriveConnectorLifecycle({ status: "forbidden", port: 48456 }).health
        .probePort,
    ).toBeUndefined();
    expect(
      deriveConnectorLifecycle(
        { status: "connected", port: 48456, descriptor },
        { healthPort: 48456 },
      ).health.probePort,
    ).toBeUndefined();
    expect(
      deriveConnectorLifecycle(
        { status: "unreachable", port: 48456, reason: "unreachable" },
        { healthPort: 48456 },
      ).health.probePort,
    ).toBeUndefined();
  });

  it("hides stale health results from another port", () => {
    const detected: ConnectorHealthState = { status: "detected", port: 48456 };
    const idle: ConnectorHealthState = { status: "idle" };
    const disconnected = { status: "disconnected" } satisfies ConnectorState;
    expect(
      deriveConnectorLifecycle(disconnected, {
        healthPort: 48456,
      }).health.visibleState(detected),
    ).toBe(detected);
    expect(
      deriveConnectorLifecycle(disconnected, {
        healthPort: 48457,
      }).health.visibleState(detected),
    ).toEqual({ status: "checking", port: 48457 });
    expect(
      deriveConnectorLifecycle(disconnected).health.visibleState(detected),
    ).toEqual({ status: "idle" });
    expect(
      deriveConnectorLifecycle(disconnected, {
        healthPort: 48456,
      }).health.visibleState(idle),
    ).toBe(idle);
  });
});

describe("retry attempt reset policy", () => {
  it("keeps attempts across connecting states on the same port", () => {
    const unreachable: ConnectorState = {
      status: "unreachable",
      port: 48456,
      reason: "unreachable",
    };
    expect(
      deriveConnectorLifecycle(unreachable, { retryAttemptPort: 48456 }).retry
        .resetAttempts,
    ).toBe(false);
    expect(
      deriveConnectorLifecycle(
        { status: "connecting", port: 48456 },
        { retryAttemptPort: 48456 },
      ).retry.resetAttempts,
    ).toBe(false);
    expect(
      deriveConnectorLifecycle(
        { status: "initializing" },
        { retryAttemptPort: 48456 },
      ).retry.resetAttempts,
    ).toBe(false);
  });

  it("resets attempts on port change or leaving the retry cycle", () => {
    expect(
      deriveConnectorLifecycle(
        {
          status: "unreachable",
          port: 48457,
          reason: "unreachable",
        },
        { retryAttemptPort: 48456 },
      ).retry.resetAttempts,
    ).toBe(true);
    expect(
      deriveConnectorLifecycle(
        { status: "connected", port: 48456, descriptor },
        { retryAttemptPort: 48456 },
      ).retry.resetAttempts,
    ).toBe(true);
    expect(
      deriveConnectorLifecycle(
        { status: "invalid-token", port: 48456 },
        { retryAttemptPort: 48456 },
      ).retry.resetAttempts,
    ).toBe(true);
    expect(
      deriveConnectorLifecycle(
        { status: "disconnected" },
        { retryAttemptPort: 48456 },
      ).retry.resetAttempts,
    ).toBe(true);
    expect(
      deriveConnectorLifecycle(
        { status: "forbidden", port: 48456 },
        { retryAttemptPort: 48456 },
      ).retry.resetAttempts,
    ).toBe(true);
  });

  it("does not reset retryable states when no attempt port is recorded", () => {
    expect(
      deriveConnectorLifecycle({
        status: "unreachable",
        port: 48456,
        reason: "unreachable",
      }).retry.resetAttempts,
    ).toBe(false);
    expect(
      deriveConnectorLifecycle({
        status: "connection-lost",
        port: 48456,
        descriptor,
      }).retry.resetAttempts,
    ).toBe(false);
    expect(
      deriveConnectorLifecycle({ status: "protocol-error", port: 48456 }).retry
        .resetAttempts,
    ).toBe(false);
    expect(
      deriveConnectorLifecycle({ status: "connected", port: 48456, descriptor })
        .retry.resetAttempts,
    ).toBe(true);
    expect(
      deriveConnectorLifecycle({ status: "disconnected" }).retry.resetAttempts,
    ).toBe(true);
  });

  it("exposes the port associated with connector states", () => {
    expect(
      deriveConnectorLifecycle({ status: "initializing" }).port,
    ).toBeUndefined();
    expect(
      deriveConnectorLifecycle({ status: "disconnected" }).port,
    ).toBeUndefined();
    expect(
      deriveConnectorLifecycle({
        status: "disconnected",
        notice: "malformed-fragment",
      }).port,
    ).toBeUndefined();
    expect(
      deriveConnectorLifecycle({ status: "connecting", port: 5000 }).port,
    ).toBe(5000);
    expect(
      deriveConnectorLifecycle({
        status: "connection-lost",
        port: 5000,
        descriptor,
      }).port,
    ).toBe(5000);
    expect(
      deriveConnectorLifecycle({ status: "connected", port: 5000, descriptor })
        .port,
    ).toBe(5000);
    expect(
      deriveConnectorLifecycle({
        status: "unreachable",
        port: 5000,
        reason: "timeout",
      }).port,
    ).toBe(5000);
    expect(
      deriveConnectorLifecycle({ status: "invalid-token", port: 5000 }).port,
    ).toBe(5000);
    expect(
      deriveConnectorLifecycle({ status: "forbidden", port: 5000 }).port,
    ).toBe(5000);
    expect(
      deriveConnectorLifecycle({ status: "protocol-error", port: 5000 }).port,
    ).toBe(5000);
  });
});

describe("check decision", () => {
  it("revalidates the connected snapshot first", () => {
    expect(
      deriveConnectorLifecycle(
        { status: "connected", port: 48456, descriptor },
        { healthPort: 48456, retryAttemptPort: 48456 },
      ).check,
    ).toEqual({
      kind: "revalidate",
      arg: { descriptor, port: 48456 },
    });
  });

  it("probes health for probe states when a valid port is configured", () => {
    expect(
      deriveConnectorLifecycle(
        { status: "disconnected" },
        { healthPort: 48456 },
      ).check,
    ).toEqual({ kind: "probe-health", port: 48456 });
    expect(
      deriveConnectorLifecycle(
        { status: "invalid-token", port: 48456 },
        { healthPort: 48457 },
      ).check,
    ).toEqual({ kind: "probe-health", port: 48457 });
    expect(
      deriveConnectorLifecycle(
        { status: "forbidden", port: 48456 },
        { healthPort: 48456 },
      ).check,
    ).toEqual({ kind: "probe-health", port: 48456 });
  });

  it("returns none for probe states without a valid port and does not fall through", () => {
    expect(deriveConnectorLifecycle({ status: "disconnected" }).check).toEqual({
      kind: "none",
    });
    expect(
      deriveConnectorLifecycle({ status: "disconnected" }, { healthPort: 0 })
        .check,
    ).toEqual({ kind: "none" });
    expect(
      deriveConnectorLifecycle({ status: "forbidden", port: 48456 }).check,
    ).toEqual({ kind: "none" });
  });

  it("revalidates retryable states and ignores healthPort", () => {
    expect(
      deriveConnectorLifecycle({
        status: "unreachable",
        port: 48456,
        reason: "unreachable",
      }).check,
    ).toEqual({ kind: "revalidate", arg: null });
    expect(
      deriveConnectorLifecycle({ status: "protocol-error", port: 48456 }).check,
    ).toEqual({ kind: "revalidate", arg: null });
    expect(
      deriveConnectorLifecycle({
        status: "connection-lost",
        port: 48456,
        descriptor,
      }).check,
    ).toEqual({
      kind: "revalidate",
      arg: { descriptor, port: 48456 },
    });
    expect(
      deriveConnectorLifecycle(
        { status: "connection-lost", port: 48456, descriptor },
        { healthPort: 48456 },
      ).check,
    ).toEqual({
      kind: "revalidate",
      arg: { descriptor, port: 48456 },
    });
  });

  it("returns none for states that neither probe nor retry", () => {
    expect(deriveConnectorLifecycle({ status: "initializing" }).check).toEqual({
      kind: "none",
    });
    expect(
      deriveConnectorLifecycle({ status: "connecting", port: 48456 }).check,
    ).toEqual({ kind: "none" });
  });
});

describe("lifecycle flags", () => {
  it("marks only initializing and connecting as in flight", () => {
    for (const [name, state] of Object.entries(states)) {
      expect(deriveConnectorLifecycle(state).inFlight).toBe(
        name === "initializing" || name === "connecting",
      );
    }
  });

  it("reports status, connected flag, and port for every state shape", () => {
    for (const [name, state] of Object.entries(states)) {
      const decisions = deriveConnectorLifecycle(state);
      expect(decisions.status).toBe(state.status);
      expect(decisions.connected).toBe(name === "connected");
      if (
        name === "initializing" ||
        name === "disconnected" ||
        name === "disconnectedNotice"
      ) {
        expect(decisions.port).toBeUndefined();
      } else {
        expect(decisions.port).toBe(48456);
      }
    }
  });

  it("exposes action kinds for every state shape", () => {
    const actionCases = [
      ["initializing", states.initializing, []],
      ["connecting", states.connecting, []],
      ["connected", states.connected, ["check", "disconnect"]],
      ["unreachable", states.unreachable, ["retry", "disconnect"]],
      ["invalidToken", states.invalidToken, ["disconnect"]],
      ["forbidden", states.forbidden, ["retry", "disconnect"]],
      ["protocolError", states.protocolError, ["retry", "disconnect"]],
      ["connectionLost", states.connectionLost, ["retry", "disconnect"]],
      ["disconnected", states.disconnected, []],
      ["disconnectedNotice", states.disconnectedNotice, []],
    ] satisfies readonly (readonly [
      string,
      ConnectorState,
      readonly ConnectorActionKind[],
    ])[];

    for (const [name, state, expected] of actionCases) {
      expect(deriveConnectorLifecycle(state).actions, name).toEqual(expected);
    }
  });
});

describe("root route gate", () => {
  it("shows the authenticated app only when connected", () => {
    for (const [name, state] of Object.entries(states)) {
      expect(deriveConnectorLifecycle(state).route.rootView).toBe(
        name === "connected" ? "app" : "connect-gate",
      );
    }
  });
});

describe("connect handoff route", () => {
  it("stays on /connect only while initializing or connecting", () => {
    expect(
      deriveConnectorLifecycle(states.initializing).route.initializationSettled,
    ).toBe(false);
    expect(
      deriveConnectorLifecycle(states.connecting).route.initializationSettled,
    ).toBe(false);
    expect(
      deriveConnectorLifecycle(states.initializing).route
        .connectHandoffRedirect,
    ).toBeUndefined();
    expect(
      deriveConnectorLifecycle(states.connecting).route.connectHandoffRedirect,
    ).toBeUndefined();
  });

  it("replaces to / for success, notices, and typed errors", () => {
    for (const [name, state] of Object.entries(states)) {
      if (name === "initializing" || name === "connecting") {
        continue;
      }
      expect(deriveConnectorLifecycle(state).route.initializationSettled).toBe(
        true,
      );
      expect(deriveConnectorLifecycle(state).route.connectHandoffRedirect).toBe(
        "/",
      );
    }
  });
});

describe("protected route access", () => {
  it("allows connected, waits while in flight, redirects otherwise", () => {
    expect(
      deriveConnectorLifecycle(states.connected).route.protectedAccess,
    ).toBe("allow");
    expect(
      deriveConnectorLifecycle(states.initializing).route.protectedAccess,
    ).toBe("pending");
    expect(
      deriveConnectorLifecycle(states.connecting).route.protectedAccess,
    ).toBe("pending");
    for (const [name, state] of Object.entries(states)) {
      if (
        name === "connected" ||
        name === "initializing" ||
        name === "connecting"
      ) {
        continue;
      }
      expect(deriveConnectorLifecycle(state).route.protectedAccess).toBe(
        "redirect",
      );
      expect(deriveConnectorLifecycle(state).route.protectedRedirect).toBe("/");
    }
    expect(
      deriveConnectorLifecycle(states.connected).route.protectedRedirect,
    ).toBeUndefined();
    expect(
      deriveConnectorLifecycle(states.initializing).route.protectedRedirect,
    ).toBeUndefined();
    expect(
      deriveConnectorLifecycle(states.connecting).route.protectedRedirect,
    ).toBeUndefined();
  });
});
