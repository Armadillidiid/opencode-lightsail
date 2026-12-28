import {
  ConnectorForbidden,
  ConnectorProtocolError,
  ConnectorTimeout,
  ConnectorUnauthorized,
  ConnectorUnreachable,
  type ConnectorClientError,
  type ConnectorDescriptorType,
  type ConnectorFragmentErrorReason,
} from "@opencode-bazook/client-runtime";

export type ConnectorDescriptor = ConnectorDescriptorType;

export type DisconnectedNotice =
  | "malformed-fragment"
  | "invalid-token-fragment"
  | "invalid-port-fragment"
  | "unexpected-error";

export interface ConnectorConnectedSnapshot {
  readonly descriptor: ConnectorDescriptor;
  readonly port: number;
}

export type ConnectorState =
  | { readonly status: "initializing" }
  | {
      readonly status: "connecting";
      readonly port: number;
      readonly previous?: ConnectorConnectedSnapshot;
    }
  | {
      readonly status: "connected";
      readonly port: number;
      readonly descriptor: ConnectorDescriptor;
    }
  | {
      readonly status: "unreachable";
      readonly port: number;
      readonly reason: "unreachable" | "timeout";
    }
  | { readonly status: "invalid-token"; readonly port: number }
  | { readonly status: "forbidden"; readonly port: number }
  | { readonly status: "protocol-error"; readonly port: number }
  | {
      readonly status: "connection-lost";
      readonly port: number;
      readonly descriptor: ConnectorDescriptor;
    }
  | { readonly status: "disconnected"; readonly notice?: DisconnectedNotice };

export interface ConnectorFailureOutcome {
  readonly state: ConnectorState;
  readonly clearCredentials: boolean;
}

export const fragmentErrorNotice = (
  reason: ConnectorFragmentErrorReason,
): DisconnectedNotice | undefined => {
  switch (reason) {
    case "missing-fragment":
      return undefined;
    case "malformed-fragment":
      return "malformed-fragment";
    case "invalid-token":
      return "invalid-token-fragment";
    case "invalid-port":
      return "invalid-port-fragment";
  }
};

/**
 * Maps typed client-runtime errors to UI states without copying error text or
 * credentials into the state tree. A failure after a known-good connection is
 * reported as connection-lost except for explicit auth/origin rejections.
 */
export const describeConnectorFailure = (
  error: ConnectorClientError,
  port: number,
  previous?: ConnectorConnectedSnapshot,
): ConnectorFailureOutcome => {
  if (error instanceof ConnectorUnauthorized) {
    return {
      state: { status: "invalid-token", port },
      clearCredentials: true,
    };
  }
  if (error instanceof ConnectorForbidden) {
    return {
      state: { status: "forbidden", port },
      clearCredentials: false,
    };
  }
  if (previous !== undefined) {
    return {
      state: {
        status: "connection-lost",
        port,
        descriptor: previous.descriptor,
      },
      clearCredentials: false,
    };
  }
  if (error instanceof ConnectorTimeout) {
    return {
      state: { status: "unreachable", port, reason: "timeout" },
      clearCredentials: false,
    };
  }
  if (error instanceof ConnectorUnreachable) {
    return {
      state: { status: "unreachable", port, reason: "unreachable" },
      clearCredentials: false,
    };
  }
  if (error instanceof ConnectorProtocolError) {
    return {
      state: { status: "protocol-error", port },
      clearCredentials: false,
    };
  }
  return {
    state: { status: "protocol-error", port },
    clearCredentials: false,
  };
};
