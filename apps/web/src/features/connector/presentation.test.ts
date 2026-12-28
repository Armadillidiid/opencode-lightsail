import { describe, expect, it } from "vitest";
import { presentConnectorStatus } from "./presentation.ts";

const descriptor = { name: "bazook", version: "1.2.3" };

describe("presentConnectorStatus", () => {
  it("presents connected details and check/disconnect actions", () => {
    const presentation = presentConnectorStatus({
      status: "connected",
      port: 48456,
      descriptor,
    });
    expect(presentation.badgeLabel).toBe("Connected");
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

  it("presents retry and disconnect actions for recoverable failures", () => {
    for (const state of [
      { status: "unreachable", port: 48456, reason: "unreachable" },
      { status: "unreachable", port: 48456, reason: "timeout" },
      { status: "forbidden", port: 48456 },
      { status: "protocol-error", port: 48456 },
    ] as const) {
      const presentation = presentConnectorStatus(state);
      expect(presentation.actions.map((action) => action.kind)).toEqual([
        "retry",
        "disconnect",
      ]);
    }
  });

  it("presents reconnect and clear actions for lost and rejected connections", () => {
    const lost = presentConnectorStatus({
      status: "connection-lost",
      port: 48456,
      descriptor,
    });
    expect(lost.details).toEqual({
      label: "Last known connector",
      descriptor,
      port: 48456,
    });
    expect(lost.actions).toEqual([
      { kind: "retry", label: "Reconnect", variant: "default" },
      { kind: "disconnect", label: "Disconnect", variant: "outline" },
    ]);

    const invalidToken = presentConnectorStatus({
      status: "invalid-token",
      port: 48456,
    });
    expect(invalidToken.actions).toEqual([
      { kind: "disconnect", label: "Clear", variant: "outline" },
    ]);
  });

  it("presents disconnected notices and no actions", () => {
    for (const notice of [
      undefined,
      "malformed-fragment",
      "invalid-token-fragment",
      "invalid-port-fragment",
    ] as const) {
      const presentation = presentConnectorStatus({
        status: "disconnected",
        ...(notice === undefined ? {} : { notice }),
      });
      expect(presentation.actions).toEqual([]);
      expect(presentation.badgeLabel).toBe("Not connected");
    }
  });
});
