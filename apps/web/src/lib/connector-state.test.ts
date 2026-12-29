import { describe, expect, it } from "vitest";
import {
  ConnectorForbidden,
  ConnectorInvalidRequest,
  ConnectorProtocolError,
  ConnectorTimeout,
  ConnectorUnauthorized,
  ConnectorUnreachable,
} from "@opencode-bazook/client-runtime/connector/failure";
import type { ConnectorDescriptor } from "@opencode-bazook/contracts";
import {
  connectorConnectedSnapshot,
  describeConnectorFailure,
  describeConnectorHealthFailure,
  fragmentErrorNotice,
  isConnectorRetryable,
} from "./connector-state.ts";

const descriptor: ConnectorDescriptor = { name: "bazook", version: "1.2.3" };

describe("fragmentErrorNotice", () => {
  it("maps fragment failures to UI notices", () => {
    expect(fragmentErrorNotice("missing-fragment")).toBeUndefined();
    expect(fragmentErrorNotice("malformed-fragment")).toBe(
      "malformed-fragment",
    );
    expect(fragmentErrorNotice("invalid-token")).toBe("invalid-token-fragment");
    expect(fragmentErrorNotice("invalid-port")).toBe("invalid-port-fragment");
  });
});

describe("describeConnectorFailure", () => {
  it("maps unreachable and timeout to connector-not-running states", () => {
    expect(
      describeConnectorFailure(
        new ConnectorUnreachable({ message: "Connector is unreachable" }),
        48456,
      ),
    ).toEqual({
      state: { status: "unreachable", port: 48456, reason: "unreachable" },
      clearCredentials: false,
    });
    expect(
      describeConnectorFailure(
        new ConnectorTimeout({ message: "Connector request timed out" }),
        48456,
      ),
    ).toEqual({
      state: { status: "unreachable", port: 48456, reason: "timeout" },
      clearCredentials: false,
    });
  });

  it("clears credentials on 401 and maps 403 separately", () => {
    expect(
      describeConnectorFailure(
        new ConnectorUnauthorized({
          message: "Connector rejected the bearer token",
          reason: "invalid_credential",
        }),
        48456,
        { descriptor, port: 48456 },
      ),
    ).toEqual({
      state: { status: "invalid-token", port: 48456 },
      clearCredentials: true,
    });
    expect(
      describeConnectorFailure(
        new ConnectorForbidden({
          message: "Connector rejected the request",
          reason: "origin_not_allowed",
        }),
        48456,
        { descriptor, port: 48456 },
      ),
    ).toEqual({
      state: { status: "forbidden", port: 48456 },
      clearCredentials: false,
    });
  });

  it("maps protocol failures to protocol-error before a connection existed", () => {
    expect(
      describeConnectorFailure(
        new ConnectorProtocolError({ message: "Connector request failed" }),
        48456,
      ),
    ).toEqual({
      state: { status: "protocol-error", port: 48456 },
      clearCredentials: false,
    });
  });

  it("maps invalid request failures to protocol-error", () => {
    expect(
      describeConnectorFailure(
        new ConnectorInvalidRequest({
          message: "Expected a valid request body",
          kind: "Payload",
        }),
        48456,
      ),
    ).toEqual({
      state: { status: "protocol-error", port: 48456 },
      clearCredentials: false,
    });
  });

  it("maps failures after a connected state to connection-lost", () => {
    for (const error of [
      new ConnectorUnreachable({ message: "Connector is unreachable" }),
      new ConnectorTimeout({ message: "Connector request timed out" }),
      new ConnectorProtocolError({ message: "Connector request failed" }),
    ]) {
      const outcome = describeConnectorFailure(error, 48456, {
        descriptor,
        port: 48456,
      });
      expect(outcome).toEqual({
        state: {
          status: "connection-lost",
          port: 48456,
          descriptor,
        },
        clearCredentials: false,
      });
    }
  });

  it("does not echo token-like content", () => {
    const outcome = describeConnectorFailure(
      new ConnectorUnauthorized({
        message: "Connector rejected the bearer token",
        reason: "invalid_credential",
      }),
      48456,
    );
    expect(JSON.stringify(outcome)).not.toContain("token=");
  });
});

describe("connector health failures", () => {
  it("maps unreachable and timeout failures to health unreachable reasons", () => {
    expect(
      describeConnectorHealthFailure(
        new ConnectorUnreachable({ message: "Connector is unreachable" }),
        48456,
      ),
    ).toEqual({
      status: "unreachable",
      port: 48456,
      reason: "unreachable",
    });
    expect(
      describeConnectorHealthFailure(
        new ConnectorTimeout({ message: "Connector request timed out" }),
        48456,
      ),
    ).toEqual({ status: "unreachable", port: 48456, reason: "timeout" });
  });

  it("maps unexpected contract responses to protocol-error", () => {
    for (const error of [
      new ConnectorUnauthorized({
        message: "Connector rejected the bearer token",
        reason: "invalid_credential",
      }),
      new ConnectorForbidden({
        message: "Connector rejected the request",
        reason: "origin_not_allowed",
      }),
      new ConnectorInvalidRequest({
        message: "Expected a valid request body",
        kind: "Payload",
      }),
      new ConnectorProtocolError({ message: "Connector request failed" }),
    ]) {
      expect(describeConnectorHealthFailure(error, 48456)).toEqual({
        status: "protocol-error",
        port: 48456,
      });
    }
  });
});

describe("connectorConnectedSnapshot", () => {
  it("extracts the previous descriptor from connected and lost states", () => {
    expect(
      connectorConnectedSnapshot({
        status: "connected",
        port: 48456,
        descriptor,
      }),
    ).toEqual({ descriptor, port: 48456 });
    expect(
      connectorConnectedSnapshot({
        status: "connection-lost",
        port: 48456,
        descriptor,
      }),
    ).toEqual({ descriptor, port: 48456 });
    expect(
      connectorConnectedSnapshot({
        status: "connecting",
        port: 48456,
        previous: { descriptor, port: 1111 },
      }),
    ).toEqual({ descriptor, port: 1111 });
    expect(
      connectorConnectedSnapshot({
        status: "unreachable",
        port: 48456,
        reason: "unreachable",
      }),
    ).toBeUndefined();
    expect(
      connectorConnectedSnapshot({ status: "disconnected" }),
    ).toBeUndefined();
  });
});

describe("isConnectorRetryable", () => {
  it("keeps retrying transport and protocol failures only", () => {
    expect(
      isConnectorRetryable({
        status: "unreachable",
        port: 48456,
        reason: "unreachable",
      }),
    ).toBe(true);
    expect(
      isConnectorRetryable({
        status: "connection-lost",
        port: 48456,
        descriptor,
      }),
    ).toBe(true);
    expect(
      isConnectorRetryable({ status: "protocol-error", port: 48456 }),
    ).toBe(true);

    expect(
      isConnectorRetryable({ status: "connected", port: 48456, descriptor }),
    ).toBe(false);
    expect(isConnectorRetryable({ status: "invalid-token", port: 48456 })).toBe(
      false,
    );
    expect(isConnectorRetryable({ status: "forbidden", port: 48456 })).toBe(
      false,
    );
    expect(isConnectorRetryable({ status: "disconnected" })).toBe(false);
    expect(isConnectorRetryable({ status: "initializing" })).toBe(false);
    expect(isConnectorRetryable({ status: "connecting", port: 48456 })).toBe(
      false,
    );
  });
});
