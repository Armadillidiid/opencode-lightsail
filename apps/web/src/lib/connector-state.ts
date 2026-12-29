import {
  type ConnectorClientError,
  type ConnectorFragmentErrorReason,
} from "@opencode-bazook/client-runtime";
import type { ConnectorDescriptor } from "@opencode-bazook/contracts";

export type DisconnectedNotice =
  | "malformed-fragment"
  | "invalid-token-fragment"
  | "invalid-port-fragment";

export interface ConnectorConnectedSnapshot {
  readonly descriptor: ConnectorDescriptor;
  readonly port: number;
}

export type ConnectorHealthState =
  | { readonly status: "idle" }
  | { readonly status: "checking"; readonly port: number }
  | { readonly status: "detected"; readonly port: number }
  | {
      readonly status: "unreachable";
      readonly port: number;
      readonly reason: "unreachable" | "timeout";
    }
  | { readonly status: "protocol-error"; readonly port: number }
  | { readonly status: "invalid-port"; readonly port: number };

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

export const connectorConnectedSnapshot = (
  state: ConnectorState,
): ConnectorConnectedSnapshot | undefined => {
  switch (state.status) {
    case "connected":
    case "connection-lost":
      return { descriptor: state.descriptor, port: state.port };
    case "connecting":
      return state.previous;
    default:
      return undefined;
  }
};

/**
 * Whether the UI retry loop should keep polling the active credential
 * candidate, whether stored, manual, or from a fragment. Connected,
 * invalid-token, forbidden, disconnected, and in-flight states stop the loop;
 * transport and protocol failures keep retrying until the connector returns or
 * a terminal auth result arrives.
 */
export const isConnectorRetryable = (state: ConnectorState): boolean =>
  state.status === "unreachable" ||
  state.status === "connection-lost" ||
  state.status === "protocol-error";

export const describeConnectorHealthFailure = (
  error: ConnectorClientError,
  port: number,
): ConnectorHealthState => {
  switch (error._tag) {
    case "ConnectorUnreachable":
      return { status: "unreachable", port, reason: "unreachable" };
    case "ConnectorTimeout":
      return { status: "unreachable", port, reason: "timeout" };
    case "ConnectorUnauthorized":
    case "ConnectorForbidden":
    case "ConnectorInvalidRequest":
    case "ConnectorNotFound":
    case "ConnectorConflict":
    case "ConnectorPasswordRevealUnavailable":
    case "ConnectorProtocolError":
      return { status: "protocol-error", port };
    default: {
      const unreachable: never = error;
      return unreachable;
    }
  }
};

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
  switch (error._tag) {
    case "ConnectorUnauthorized":
      return {
        state: { status: "invalid-token", port },
        clearCredentials: true,
      };
    case "ConnectorForbidden":
      return {
        state: { status: "forbidden", port },
        clearCredentials: false,
      };
    case "ConnectorUnreachable":
    case "ConnectorTimeout":
    case "ConnectorInvalidRequest":
    case "ConnectorNotFound":
    case "ConnectorConflict":
    case "ConnectorPasswordRevealUnavailable":
    case "ConnectorProtocolError": {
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
      switch (error._tag) {
        case "ConnectorUnreachable":
          return {
            state: { status: "unreachable", port, reason: "unreachable" },
            clearCredentials: false,
          };
        case "ConnectorTimeout":
          return {
            state: { status: "unreachable", port, reason: "timeout" },
            clearCredentials: false,
          };
        case "ConnectorInvalidRequest":
        case "ConnectorNotFound":
        case "ConnectorConflict":
        case "ConnectorPasswordRevealUnavailable":
        case "ConnectorProtocolError":
          return {
            state: { status: "protocol-error", port },
            clearCredentials: false,
          };
        default: {
          const unreachable: never = error;
          return unreachable;
        }
      }
    }
    default: {
      const unreachable: never = error;
      return unreachable;
    }
  }
};
