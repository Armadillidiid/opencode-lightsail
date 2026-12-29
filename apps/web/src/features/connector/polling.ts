import type { ConnectorState } from "#/lib/connector-state.ts";
import {
  ConnectorHealthIntervalMs,
  ConnectorRetryIntervalMs,
  connectorStatePort,
  healthProbePort,
  retryRevalidateArg,
  shouldAutoRetry,
  shouldResetRetryAttempts,
} from "#/lib/connector-policy.ts";

export type ConnectorRevalidateArg = ReturnType<typeof retryRevalidateArg>;

export interface ConnectorTimers {
  /**
   * Schedule a repeating callback and return a function that cancels it.
   */
  setInterval(callback: () => void, intervalMs: number): () => void;
}

export const browserConnectorTimers: ConnectorTimers = {
  setInterval: (callback, intervalMs) => {
    const handle = globalThis.setInterval(callback, intervalMs);
    return () => {
      globalThis.clearInterval(handle);
    };
  },
};

export interface ConnectorPollingOptions {
  readonly timers?: ConnectorTimers;
  readonly revalidate: (arg: ConnectorRevalidateArg) => void;
  readonly probeHealth: (port: number) => void;
}

export interface ConnectorPolling {
  readonly syncRetry: (state: ConnectorState) => void;
  readonly syncHealth: (
    state: ConnectorState,
    healthPort: number | undefined,
  ) => void;
  readonly attempts: () => number;
  readonly subscribe: (listener: () => void) => () => void;
  readonly dispose: () => void;
}

interface RetryAttempts {
  readonly attempts: number;
  readonly port: number;
}

/**
 * Owns the retry and health polling lifecycles outside UI effects so the
 * scheduling, attempt counter, and stop conditions are driven by an injected
 * timer source and can be tested with fake timers.
 */
export const createConnectorPolling = (
  options: ConnectorPollingOptions,
): ConnectorPolling => {
  const timers = options.timers ?? browserConnectorTimers;
  const listeners = new Set<() => void>();
  let retryAttempts: RetryAttempts | null = null;
  let retryCancel: (() => void) | undefined;
  let healthCancel: (() => void) | undefined;

  const notify = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  const setRetryAttempts = (next: RetryAttempts | null) => {
    if (next === retryAttempts) {
      return;
    }
    retryAttempts = next;
    notify();
  };

  const cancelRetry = () => {
    retryCancel?.();
    retryCancel = undefined;
  };

  const cancelHealth = () => {
    healthCancel?.();
    healthCancel = undefined;
  };

  const syncRetry = (state: ConnectorState) => {
    const retryPort = connectorStatePort(state);
    if (shouldAutoRetry(state)) {
      if (
        retryPort !== undefined &&
        (retryAttempts === null || retryAttempts.port !== retryPort)
      ) {
        setRetryAttempts({ attempts: 0, port: retryPort });
      }
    } else if (
      retryAttempts !== null &&
      shouldResetRetryAttempts(retryAttempts.port, state)
    ) {
      setRetryAttempts(null);
    }

    cancelRetry();
    if (!shouldAutoRetry(state)) {
      return;
    }
    const arg = retryRevalidateArg(state);
    retryCancel = timers.setInterval(() => {
      if (retryAttempts !== null) {
        setRetryAttempts({
          ...retryAttempts,
          attempts: retryAttempts.attempts + 1,
        });
      }
      options.revalidate(arg);
    }, ConnectorRetryIntervalMs);
  };

  const syncHealth = (
    state: ConnectorState,
    candidatePort: number | undefined,
  ) => {
    cancelHealth();
    const port = healthProbePort(state, candidatePort);
    if (port === undefined) {
      return;
    }
    options.probeHealth(port);
    healthCancel = timers.setInterval(() => {
      options.probeHealth(port);
    }, ConnectorHealthIntervalMs);
  };

  const dispose = () => {
    cancelRetry();
    cancelHealth();
    listeners.clear();
  };

  return {
    syncRetry,
    syncHealth,
    attempts: () => retryAttempts?.attempts ?? 0,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose,
  };
};
