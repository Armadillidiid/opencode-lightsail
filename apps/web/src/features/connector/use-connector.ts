import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  authenticateConnectorAtom,
  clearConnectorAuthErrorAtom,
  connectorAuthErrorAtom,
  connectorHealthPortAtom,
  connectorHealthStateAtom,
  connectorRetryAttemptsAtom,
  connectorStateAtom,
  disconnectConnectorAtom,
  probeConnectorHealthAtom,
  revalidateConnectorAtom,
} from "#/lib/connector.ts";
import {
  healthProbePort,
  retryRevalidateArg,
  shouldAutoRetry,
  shouldProbeHealth,
} from "#/lib/connector-policy.ts";

export function useConnector() {
  const state = useAtomValue(connectorStateAtom);
  const healthState = useAtomValue(connectorHealthStateAtom);
  const authError = useAtomValue(connectorAuthErrorAtom);
  const attempts = useAtomValue(connectorRetryAttemptsAtom);
  const healthPort = useAtomValue(connectorHealthPortAtom);
  const revalidateConnector = useAtomSet(revalidateConnectorAtom);
  const disconnectConnector = useAtomSet(disconnectConnectorAtom);
  const authenticateConnector = useAtomSet(authenticateConnectorAtom);
  const clearAuthError = useAtomSet(clearConnectorAuthErrorAtom);
  const probeConnectorHealth = useAtomSet(probeConnectorHealthAtom);
  const setHealthPort = useAtomSet(connectorHealthPortAtom);
  const probePort = healthProbePort(state, healthPort);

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
    setHealthPort,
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
