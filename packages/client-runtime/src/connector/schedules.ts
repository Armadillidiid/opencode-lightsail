import { deriveConnectorLifecycle } from "./lifecycle.ts";
import type {
  ConnectorConnectedSnapshot,
  ConnectorState,
} from "./session-state.ts";

export interface ConnectorRetryProgress {
  readonly attempts: number;
  readonly port: number;
}

export type ConnectorRetryScheduleDecision =
  | {
      readonly kind: "retry";
      readonly port: number;
      readonly revalidateArg: ConnectorConnectedSnapshot | null;
      readonly initializeProgress: boolean;
    }
  | { readonly kind: "reset-progress" }
  | { readonly kind: "idle" };

export type ConnectorHealthScheduleDecision =
  | { readonly kind: "probe"; readonly port: number }
  | { readonly kind: "none" };

export const deriveConnectorRetrySchedule = (
  state: ConnectorState,
  progress: ConnectorRetryProgress | null,
): ConnectorRetryScheduleDecision => {
  const lifecycle = deriveConnectorLifecycle(state, {
    retryAttemptPort: progress?.port,
  });
  if (lifecycle.retry.active) {
    if (lifecycle.port === undefined) {
      return { kind: "idle" };
    }
    return {
      kind: "retry",
      port: lifecycle.port,
      revalidateArg: lifecycle.retry.revalidateArg,
      initializeProgress: progress === null || progress.port !== lifecycle.port,
    };
  }
  if (progress !== null && lifecycle.retry.resetAttempts) {
    return { kind: "reset-progress" };
  }
  return { kind: "idle" };
};

export const nextConnectorRetryProgress = (
  progress: ConnectorRetryProgress | null,
  port: number,
): ConnectorRetryProgress => ({
  attempts:
    progress !== null && progress.port === port ? progress.attempts + 1 : 1,
  port,
});

export const deriveConnectorHealthSchedule = (
  state: ConnectorState,
  healthPort: number | undefined,
): ConnectorHealthScheduleDecision => {
  const port = deriveConnectorLifecycle(state, { healthPort }).health.probePort;
  return port === undefined ? { kind: "none" } : { kind: "probe", port };
};

export const deriveConnectorMonitorSchedule = (
  state: ConnectorState,
): ConnectorConnectedSnapshot | undefined =>
  deriveConnectorLifecycle(state).monitor.revalidateArg;
