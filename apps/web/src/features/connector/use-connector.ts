import { useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import { useEffect, useMemo, useSyncExternalStore } from "react";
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
  browserConnectorTimers,
  createConnectorPolling,
  type ConnectorTimers,
} from "./polling.ts";
import {
  healthProbePort,
  retryRevalidateArg,
  shouldAutoRetry,
  shouldProbeHealth,
} from "./retry-policy.ts";

export interface UseConnectorOptions {
  /**
   * The port currently entered on the Connect gate. Valid ports are probed
   * through the unauthenticated health endpoint while disconnected.
   */
  readonly healthPort?: number;
  /**
   * Timer source used for retry and health polling. Defaults to real browser
   * intervals; tests can inject fake timers or a scheduler.
   */
  readonly timers?: ConnectorTimers;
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
  const timers = options.timers ?? browserConnectorTimers;
  const polling = useMemo(
    () =>
      createConnectorPolling({
        timers,
        revalidate: (arg) => {
          revalidateConnector(arg);
        },
        probeHealth: (port) => {
          probeConnectorHealth(port);
        },
      }),
    [timers, revalidateConnector, probeConnectorHealth],
  );
  const attempts = useSyncExternalStore(
    polling.subscribe,
    polling.attempts,
    polling.attempts,
  );

  // Retry retryable stored/manual credentials about every two seconds and
  // probe the health endpoint immediately and on port changes while
  // disconnected. Both loops stop when the connector state leaves their
  // active statuses.
  useEffect(() => {
    polling.syncRetry(state);
  }, [polling, state]);

  useEffect(() => {
    polling.syncHealth(state, options.healthPort);
  }, [polling, state, options.healthPort]);

  useEffect(() => () => polling.dispose(), [polling]);

  const probePort = healthProbePort(state, options.healthPort);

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
    attempts,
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
