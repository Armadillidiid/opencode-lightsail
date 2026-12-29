import { describe, expect, it } from "vitest";
import {
  presentConnectorHealth,
  presentConnectorStatus,
  retryAttemptLabel,
} from "./presentation.ts";

const descriptor = { name: "bazook", version: "1.2.3" };

describe("presentConnectorStatus", () => {
  it("presents connected details and check/disconnect actions", () => {
    const presentation = presentConnectorStatus({
      status: "connected",
      port: 48456,
      descriptor,
    });
    expect(presentation.badgeLabel).toBe("Connected");
    expect(presentation.tone).toBe("ok");
    expect(presentation.glyph).toBe("check");
    expect(presentation.details).toEqual({
      label: "Connector",
      descriptor,
      port: 48456,
    });
    expect(presentation.actions).toEqual([
      { kind: "check", label: "Check connection", variant: "outline" },
      { kind: "disconnect", label: "Disconnect", variant: "outline" },
    ]);
  });

  it("presents Retry now and Disconnect for recoverable failures", () => {
    for (const state of [
      { status: "unreachable", port: 48456, reason: "unreachable" },
      { status: "unreachable", port: 48456, reason: "timeout" },
      { status: "forbidden", port: 48456 },
      { status: "protocol-error", port: 48456 },
      { status: "connection-lost", port: 48456, descriptor },
    ] as const) {
      const presentation = presentConnectorStatus(state);
      expect(presentation.tone).toBe("error");
      expect(presentation.actions).toEqual([
        { kind: "retry", label: "Retry now", variant: "default" },
        { kind: "disconnect", label: "Disconnect", variant: "outline" },
      ]);
    }
  });

  it("presents last known descriptor for connection-lost", () => {
    const lost = presentConnectorStatus({
      status: "connection-lost",
      port: 48456,
      descriptor,
    });
    expect(lost.badgeLabel).toBe("Connection lost");
    expect(lost.details).toEqual({
      label: "Last known connector",
      descriptor,
      port: 48456,
    });
  });

  it("presents Clear for a rejected token", () => {
    const invalidToken = presentConnectorStatus({
      status: "invalid-token",
      port: 48456,
    });
    expect(invalidToken.badgeLabel).toBe("Invalid token");
    expect(invalidToken.tone).toBe("error");
    expect(invalidToken.glyph).toBe("key");
    expect(invalidToken.actions).toEqual([
      { kind: "disconnect", label: "Clear", variant: "outline" },
    ]);
  });

  it("presents disconnected notices with typed titles and no actions", () => {
    const plain = presentConnectorStatus({ status: "disconnected" });
    expect(plain.badgeLabel).toBe("Not connected");
    expect(plain.badgeVariant).toBe("outline");
    expect(plain.tone).toBe("neutral");
    expect(plain.glyph).toBe("terminal");
    expect(plain.actions).toEqual([]);
    expect(plain.title).toBe("Connect to your Local connector");

    for (const notice of [
      "malformed-fragment",
      "invalid-token-fragment",
      "invalid-port-fragment",
    ] as const) {
      const presentation = presentConnectorStatus({
        status: "disconnected",
        notice,
      });
      expect(presentation.actions).toEqual([]);
      expect(presentation.badgeLabel).toBe("Link problem");
      expect(presentation.badgeVariant).toBe("destructive");
      expect(presentation.tone).toBe("error");
      expect(presentation.glyph).toBe("alert");
      expect(presentation.title).not.toBe(plain.title);
    }
  });

  it("describes live connecting and retryable states", () => {
    const initializing = presentConnectorStatus({ status: "initializing" });
    expect(initializing.badgeLabel).toBe("Starting");
    expect(initializing.tone).toBe("busy");
    expect(initializing.glyph).toBe("spinner");
    const connecting = presentConnectorStatus({
      status: "connecting",
      port: 48456,
    });
    expect(connecting.badgeLabel).toBe("Connecting");
    expect(connecting.tone).toBe("busy");
    expect(connecting.glyph).toBe("spinner");
    expect(connecting.description).toContain("localhost:48456");
  });
});

describe("retryAttemptLabel", () => {
  it("shows a human attempt count starting at one", () => {
    expect(retryAttemptLabel(0)).toBe("Still trying, attempt 1");
    expect(retryAttemptLabel(1)).toBe("Still trying, attempt 1");
    expect(retryAttemptLabel(7)).toBe("Still trying, attempt 7");
  });
});

describe("presentConnectorHealth", () => {
  it("distinguishes detected, missing, and unexpected services", () => {
    expect(
      presentConnectorHealth({ status: "detected", port: 48456 }, 48456),
    ).toMatchObject({ tone: "detected" });
    expect(
      presentConnectorHealth(
        { status: "unreachable", port: 48456, reason: "unreachable" },
        48456,
      ),
    ).toMatchObject({ tone: "missing" });
    expect(
      presentConnectorHealth({ status: "protocol-error", port: 48456 }, 48456),
    ).toMatchObject({ tone: "error" });
    expect(presentConnectorHealth({ status: "idle" }, 48456)).toMatchObject({
      tone: "idle",
    });
    expect(
      presentConnectorHealth({ status: "checking", port: 48456 }, 48456),
    ).toMatchObject({ tone: "checking" });
    expect(
      presentConnectorHealth({ status: "invalid-port", port: 0 }, 48456),
    ).toMatchObject({ tone: "error" });
  });
});
