import { isValidConnectorPort } from "@opencode-bazook/client-runtime";
import {
  connectorConnectedSnapshot,
  isConnectorRetryable,
  type ConnectorConnectedSnapshot,
  type ConnectorHealthState,
  type ConnectorState,
} from "#/lib/connector-state.ts";

export const ConnectorRetryIntervalMs = 2000;
export const ConnectorHealthIntervalMs = 2000;
export const ConnectorMonitorIntervalMs = 5000;

export const shouldAutoRetry = (state: ConnectorState): boolean =>
  isConnectorRetryable(state);

export const shouldMonitorConnection = (state: ConnectorState): boolean =>
  state.status === "connected";

/**
 * Snapshot passed to the background monitor while a Connector session is
 * connected so a dropped connection resolves to connection-lost.
 */
export const monitorRevalidateArg = (
  state: ConnectorState,
): ConnectorConnectedSnapshot | undefined =>
  shouldMonitorConnection(state)
    ? connectorConnectedSnapshot(state)
    : undefined;

/**
 * Preserve the last known-good descriptor when revalidating a dropped
 * connection so a failed retry stays a connection-lost notice instead of
 * downgrading to a cold "unreachable" state. Revalidation itself resolves the
 * pending manual/fragment candidate or stored credentials.
 */
export const retryRevalidateArg = (
  state: ConnectorState,
): ConnectorConnectedSnapshot | null =>
  isConnectorRetryable(state)
    ? (connectorConnectedSnapshot(state) ?? null)
    : null;

/**
 * Health probing applies when no usable Connector session is known. Rejected
 * token states (401/403) hold no saved credentials, just like disconnected,
 * while states with a known session revalidate through the protected endpoint.
 */
export const shouldProbeHealth = (state: ConnectorState): boolean => {
  switch (state.status) {
    case "disconnected":
    case "invalid-token":
    case "forbidden":
      return true;
    case "initializing":
    case "connecting":
    case "connected":
    case "unreachable":
    case "connection-lost":
    case "protocol-error":
      return false;
    default: {
      const unreachable: never = state;
      return unreachable;
    }
  }
};

export const healthProbePort = (
  state: ConnectorState,
  candidatePort: number | undefined,
): number | undefined => {
  if (!shouldProbeHealth(state)) {
    return undefined;
  }
  if (candidatePort === undefined || !isValidConnectorPort(candidatePort)) {
    return undefined;
  }
  return candidatePort;
};

/**
 * The port associated with the current connector state, if any. Used to reset
 * retry attempts on a different target and to seed the gate's port input from
 * a stored session.
 */
export const connectorStatePort = (state: ConnectorState): number | undefined =>
  "port" in state ? state.port : undefined;

/**
 * Reset attempts only when the state has left the retry cycle (connected,
 * rejected, disconnected) or the target port changed. In-flight connecting
 * states are part of an ongoing retry and keep their counter.
 */
export const shouldResetRetryAttempts = (
  attemptPort: number | undefined,
  state: ConnectorState,
): boolean => {
  if (isConnectorRetryable(state)) {
    return (
      attemptPort !== undefined && attemptPort !== connectorStatePort(state)
    );
  }
  if (state.status === "initializing" || state.status === "connecting") {
    return false;
  }
  return true;
};

/**
 * Hide a health result left over from a previous port while the existing or
 * next probe for the current port resolves.
 */
export const visibleHealthState = (
  health: ConnectorHealthState,
  port: number | undefined,
): ConnectorHealthState => {
  if (port === undefined) {
    return { status: "idle" };
  }
  if (health.status === "idle" || health.port === port) {
    return health;
  }
  return { status: "checking", port };
};
