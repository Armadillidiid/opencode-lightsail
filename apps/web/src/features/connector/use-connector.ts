import { useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  connectorStateAtom,
  disconnectConnectorAtom,
  initializeConnectorAtom,
  revalidateConnectorAtom,
} from "#/lib/connector.ts";

export function useConnector() {
  useAtomMount(initializeConnectorAtom);
  const state = useAtomValue(connectorStateAtom);
  const revalidateConnector = useAtomSet(revalidateConnectorAtom);
  const disconnectConnector = useAtomSet(disconnectConnectorAtom);

  return {
    state,
    retry: () => {
      revalidateConnector(
        state.status === "connection-lost"
          ? { descriptor: state.descriptor, port: state.port }
          : null,
      );
    },
    check: () => {
      if (state.status === "connected") {
        revalidateConnector({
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
