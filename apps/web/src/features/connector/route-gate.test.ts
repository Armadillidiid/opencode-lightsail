import { describe, expect, it } from "vitest";
import type { ConnectorState } from "#/lib/connector-state.ts";
import {
  connectHandoffRedirect,
  isConnectorInitializationSettled,
  protectedRouteAccess,
  protectedRouteRedirect,
  rootViewForConnectorState,
} from "./route-gate.ts";

const descriptor = { name: "bazook", version: "1.2.3" };

const states: Record<string, ConnectorState> = {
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
};

describe("root route gate", () => {
  it("shows the authenticated app only when connected", () => {
    for (const [name, state] of Object.entries(states)) {
      expect(rootViewForConnectorState(state)).toBe(
        name === "connected" ? "app" : "connect-gate",
      );
    }
  });
});

describe("connect handoff route", () => {
  it("stays on /connect only while initializing or connecting", () => {
    expect(isConnectorInitializationSettled(states.initializing)).toBe(false);
    expect(isConnectorInitializationSettled(states.connecting)).toBe(false);
    expect(connectHandoffRedirect(states.initializing)).toBeUndefined();
    expect(connectHandoffRedirect(states.connecting)).toBeUndefined();
  });

  it("replaces to / for success, notices, and typed errors", () => {
    for (const [name, state] of Object.entries(states)) {
      if (name === "initializing" || name === "connecting") {
        continue;
      }
      expect(isConnectorInitializationSettled(state)).toBe(true);
      expect(connectHandoffRedirect(state)).toBe("/");
    }
  });
});

describe("protected route access", () => {
  it("allows connected, waits while in flight, redirects otherwise", () => {
    expect(protectedRouteAccess(states.connected)).toBe("allow");
    expect(protectedRouteAccess(states.initializing)).toBe("pending");
    expect(protectedRouteAccess(states.connecting)).toBe("pending");
    for (const [name, state] of Object.entries(states)) {
      if (
        name === "connected" ||
        name === "initializing" ||
        name === "connecting"
      ) {
        continue;
      }
      expect(protectedRouteAccess(state)).toBe("redirect");
      expect(protectedRouteRedirect(state)).toBe("/");
    }
    expect(protectedRouteRedirect(states.connected)).toBeUndefined();
    expect(protectedRouteRedirect(states.initializing)).toBeUndefined();
    expect(protectedRouteRedirect(states.connecting)).toBeUndefined();
  });
});
