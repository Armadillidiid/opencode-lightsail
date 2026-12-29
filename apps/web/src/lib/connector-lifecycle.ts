import { isValidConnectorPort } from "@opencode-bazook/client-runtime/connector/credentials";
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

export type ConnectorActionKind = "check" | "retry" | "disconnect";
export type RootConnectorView = "connect-gate" | "app";
export type ProtectedRouteAccess = "allow" | "pending" | "redirect";

export type ConnectorCheckDecision =
  | {
      readonly kind: "revalidate";
      readonly arg: ConnectorConnectedSnapshot | null;
    }
  | { readonly kind: "probe-health"; readonly port: number }
  | { readonly kind: "none" };

export interface ConnectorLifecycleOptions {
  readonly healthPort?: number;
  readonly retryAttemptPort?: number;
}

export interface ConnectorLifecycleDecisions {
  readonly status: ConnectorState["status"];
  readonly port: number | undefined;
  readonly connected: boolean;
  readonly inFlight: boolean;
  readonly retry: {
    readonly active: boolean;
    readonly revalidateArg: ConnectorConnectedSnapshot | null;
    readonly resetAttempts: boolean;
  };
  readonly health: {
    readonly probes: boolean;
    readonly probePort: number | undefined;
    readonly visibleState: (
      health: ConnectorHealthState,
    ) => ConnectorHealthState;
  };
  readonly monitor: {
    readonly revalidateArg: ConnectorConnectedSnapshot | undefined;
  };
  readonly check: ConnectorCheckDecision;
  readonly route: {
    readonly rootView: RootConnectorView;
    readonly initializationSettled: boolean;
    readonly connectHandoffRedirect: "/" | undefined;
    readonly protectedAccess: ProtectedRouteAccess;
    readonly protectedRedirect: "/" | undefined;
  };
  readonly actions: readonly ConnectorActionKind[];
}

const connectorStatePort = (state: ConnectorState): number | undefined =>
  "port" in state ? state.port : undefined;

const monitorRevalidateArg = (
  state: ConnectorState,
): ConnectorConnectedSnapshot | undefined =>
  state.status === "connected" ? connectorConnectedSnapshot(state) : undefined;

const retryRevalidateArg = (
  state: ConnectorState,
): ConnectorConnectedSnapshot | null =>
  isConnectorRetryable(state)
    ? (connectorConnectedSnapshot(state) ?? null)
    : null;

const shouldProbeHealth = (state: ConnectorState): boolean => {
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

const healthProbePort = (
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

const shouldResetRetryAttempts = (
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

const visibleHealthState = (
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

const checkDecision = (
  state: ConnectorState,
  monitorRevalidate: ConnectorConnectedSnapshot | undefined,
  probes: boolean,
  probePort: number | undefined,
  retryRevalidate: ConnectorConnectedSnapshot | null,
): ConnectorCheckDecision => {
  if (state.status === "connected") {
    return { kind: "revalidate", arg: monitorRevalidate ?? null };
  }
  if (probes) {
    return probePort !== undefined
      ? { kind: "probe-health", port: probePort }
      : { kind: "none" };
  }
  if (isConnectorRetryable(state)) {
    return { kind: "revalidate", arg: retryRevalidate };
  }
  return { kind: "none" };
};

const actionsForState = (
  state: ConnectorState,
): readonly ConnectorActionKind[] => {
  switch (state.status) {
    case "connected":
      return ["check", "disconnect"];
    case "unreachable":
    case "forbidden":
    case "protocol-error":
    case "connection-lost":
      return ["retry", "disconnect"];
    case "invalid-token":
      return ["disconnect"];
    case "initializing":
    case "connecting":
    case "disconnected":
      return [];
    default: {
      const unreachable: never = state;
      return unreachable;
    }
  }
};

export const deriveConnectorLifecycle = (
  state: ConnectorState,
  options: ConnectorLifecycleOptions = {},
): ConnectorLifecycleDecisions => {
  const port = connectorStatePort(state);
  const connected = state.status === "connected";
  const inFlight =
    state.status === "initializing" || state.status === "connecting";
  const probes = shouldProbeHealth(state);
  const probePort = healthProbePort(state, options.healthPort);
  const retryRevalidate = retryRevalidateArg(state);
  const monitorRevalidate = monitorRevalidateArg(state);
  const initialized = !inFlight;
  const protectedAccess: ProtectedRouteAccess = connected
    ? "allow"
    : inFlight
      ? "pending"
      : "redirect";

  return {
    status: state.status,
    port,
    connected,
    inFlight,
    retry: {
      active: isConnectorRetryable(state),
      revalidateArg: retryRevalidate,
      resetAttempts: shouldResetRetryAttempts(options.retryAttemptPort, state),
    },
    health: {
      probes,
      probePort,
      visibleState: (health) => visibleHealthState(health, options.healthPort),
    },
    monitor: {
      revalidateArg: monitorRevalidate,
    },
    check: checkDecision(
      state,
      monitorRevalidate,
      probes,
      probePort,
      retryRevalidate,
    ),
    route: {
      rootView: connected ? "app" : "connect-gate",
      initializationSettled: initialized,
      connectHandoffRedirect: initialized ? "/" : undefined,
      protectedAccess,
      protectedRedirect: protectedAccess === "redirect" ? "/" : undefined,
    },
    actions: actionsForState(state),
  };
};
