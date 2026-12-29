import { useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import { useEffect, useState } from "react";
import {
  authenticateConnectorAtom,
  clearConnectorAuthErrorAtom,
  connectorAuthErrorAtom,
  connectorHealthStateAtom,
  connectorStateAtom,
  disconnectConnectorAtom,
  initializeConnectorAtom,
  probeConnectorHealthAtom,
  revalidateConnectorAtom,
} from "#/lib/connector.ts";
import {
  ConnectorHealthIntervalMs,
  ConnectorRetryIntervalMs,
  connectorStatePort,
  healthProbePort,
  retryRevalidateArg,
  shouldAutoRetry,
  shouldProbeHealth,
  shouldResetRetryAttempts,
} from "./retry-policy.ts";

export interface UseConnectorOptions {
  /**
   * The port currently entered on the Connect gate. Valid ports are probed
   * through the unauthenticated health endpoint while no usable token is
   * known.
   */
  readonly healthPort?: number;
}

interface RetryAttempts {
  readonly attempts: number;
  readonly port: number;
}

export function useConnector(options: UseConnectorOptions = {}) {
  useAtomMount(initializeConnectorAtom);
  const state = useAtomValue(connectorStateAtom);
  const healthState = useAtomValue(connectorHealthStateAtom);
  const authError = useAtomValue(connectorAuthErrorAtom);
  const revalidateConnector = useAtomSet(revalidateConnectorAtom);
  const disconnectConnector = useAtomSet(disconnectConnectorAtom);
  const authenticateConnector = useAtomSet(authenticateConnectorAtom);
  const clearAuthError = useAtomSet(clearConnectorAuthErrorAtom);
  const probeConnectorHealth = useAtomSet(probeConnectorHealthAtom);
  const [retryAttempts, setRetryAttempts] = useState<RetryAttempts | null>(
    null,
  );

  // Reset the attempt counter when leaving the retry cycle or changing target
  // port, while preserving it across the transient connecting state.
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

  // Auto-retry retryable stored/manual credentials about every two seconds.
  useEffect(() => {
    if (!shouldAutoRetry(state)) {
      return;
    }
    const arg = retryRevalidateArg(state);
    const timer = setInterval(() => {
      setRetryAttempts((previous) =>
        previous === null
          ? previous
          : { ...previous, attempts: previous.attempts + 1 },
      );
      revalidateConnector(arg);
    }, ConnectorRetryIntervalMs);
    return () => clearInterval(timer);
  }, [state, revalidateConnector]);

  // When no usable token is known, probe the unauthenticated health endpoint
  // immediately and on port changes, then poll until a token is supplied or
  // the state changes.
  const probePort = healthProbePort(state, options.healthPort);
  useEffect(() => {
    if (probePort === undefined) {
      return;
    }
    probeConnectorHealth(probePort);
    const timer = setInterval(() => {
      probeConnectorHealth(probePort);
    }, ConnectorHealthIntervalMs);
    return () => clearInterval(timer);
  }, [probePort, probeConnectorHealth]);

  const retry = () => {
    revalidateConnector(retryRevalidateArg(state));
  };

  const check = () => {
    if (state.status === "connected") {
      revalidateConnector({
        descriptor: state.descriptor,
        port: state.port,
      });
      return;
    }
    if (shouldProbeHealth(state)) {
      if (probePort !== undefined) {
        probeConnectorHealth(probePort);
      }
      return;
    }
    if (shouldAutoRetry(state)) {
      retry();
    }
  };

  const probeHealth = () => {
    if (probePort !== undefined) {
      probeConnectorHealth(probePort);
    }
  };

  return {
    state,
    healthState,
    authError,
    attempts: retryAttempts?.attempts ?? 0,
    retry,
    check,
    probeHealth,
    authenticate: (token: string, port: number) => {
      authenticateConnector({ token, port });
    },
    clearAuthError: () => {
      clearAuthError(undefined);
    },
    disconnect: () => {
      disconnectConnector(undefined);
    },
  };
}
