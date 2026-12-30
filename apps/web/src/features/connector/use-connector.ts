import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { ConnectorCredentials } from "@opencode-bazook/client-runtime/connector/credentials";
import { deriveConnectorLifecycle } from "@opencode-bazook/client-runtime/connector/lifecycle";
import {
  authenticateConnectorAtom,
  connectorHealthPortAtom,
  connectorHealthStateAtom,
  connectorRetryAttemptsAtom,
  connectorStateAtom,
  disconnectConnectorAtom,
  probeConnectorHealthAtom,
  revalidateConnectorAtom,
} from "#/lib/connector.ts";

export function useConnector() {
  const state = useAtomValue(connectorStateAtom);
  const healthState = useAtomValue(connectorHealthStateAtom);
  const attempts = useAtomValue(connectorRetryAttemptsAtom);
  const healthPort = useAtomValue(connectorHealthPortAtom);
  const revalidateConnector = useAtomSet(revalidateConnectorAtom);
  const disconnectConnector = useAtomSet(disconnectConnectorAtom);
  const authenticateConnector = useAtomSet(authenticateConnectorAtom);
  const probeConnectorHealth = useAtomSet(probeConnectorHealthAtom);
  const setHealthPort = useAtomSet(connectorHealthPortAtom);
  const lifecycle = deriveConnectorLifecycle(state, { healthPort });

  const retry = () => {
    revalidateConnector(lifecycle.retry.revalidateArg);
  };

  const check = () => {
    switch (lifecycle.check.kind) {
      case "revalidate":
        revalidateConnector(lifecycle.check.arg);
        return;
      case "probe-health":
        probeConnectorHealth(lifecycle.check.port);
        return;
      case "none":
        return;
    }
  };

  const probeHealth = () => {
    if (lifecycle.health.probePort !== undefined) {
      probeConnectorHealth(lifecycle.health.probePort);
    }
  };

  return {
    state,
    healthState,
    attempts,
    lifecycle,
    setHealthPort,
    retry,
    check,
    probeHealth,
    authenticate: (credentials: ConnectorCredentials) => {
      authenticateConnector(credentials);
    },
    disconnect: () => {
      disconnectConnector(undefined);
    },
  };
}
