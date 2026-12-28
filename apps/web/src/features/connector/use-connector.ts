import { useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  checkConnectorAtom,
  connectorStateAtom,
  disconnectConnectorAtom,
  initializeConnectorAtom,
  retryConnectorAtom,
} from "#/lib/connector.ts";

export function useConnector() {
  useAtomMount(initializeConnectorAtom);
  const state = useAtomValue(connectorStateAtom);
  const retryConnector = useAtomSet(retryConnectorAtom);
  const checkConnector = useAtomSet(checkConnectorAtom);
  const disconnectConnector = useAtomSet(disconnectConnectorAtom);

  return {
    state,
    retry: () => {
      retryConnector(
        state.status === "connection-lost"
          ? { descriptor: state.descriptor, port: state.port }
          : null,
      );
    },
    check: () => {
      if (state.status === "connected") {
        checkConnector({
          descriptor: state.descriptor,
          port: state.port,
        });
      }
    },
    disconnect: () => {
      disconnectConnector(undefined);
    },
  };
}
