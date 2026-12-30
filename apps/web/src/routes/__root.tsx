import { useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import { useEffect } from "react";
import { Outlet, createRootRoute } from "@tanstack/react-router";

import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools";
import { TanStackDevtools } from "@tanstack/react-devtools";

import { deriveConnectorLifecycle } from "@opencode-bazook/client-runtime/connector/lifecycle";
import {
  connectorControllerAtom,
  connectorStateAtom,
  monitorConnectorAtom,
} from "#/lib/connector.ts";

import "../styles.css";

export const Route = createRootRoute({
  component: RootComponent,
});

function ConnectorMonitorEvents() {
  const state = useAtomValue(connectorStateAtom);
  const monitorConnector = useAtomSet(monitorConnectorAtom);

  useEffect(() => {
    const snapshot = deriveConnectorLifecycle(state).monitor.revalidateArg;
    if (snapshot === undefined) {
      return;
    }
    const revalidate = () => {
      monitorConnector(snapshot);
    };
    const revalidateIfVisible = () => {
      if (document.visibilityState === "visible") {
        revalidate();
      }
    };
    window.addEventListener("focus", revalidate);
    document.addEventListener("visibilitychange", revalidateIfVisible);
    return () => {
      window.removeEventListener("focus", revalidate);
      document.removeEventListener("visibilitychange", revalidateIfVisible);
    };
  }, [state, monitorConnector]);

  return null;
}

function RootComponent() {
  useAtomMount(connectorControllerAtom);

  return (
    <>
      <ConnectorMonitorEvents />
      <Outlet />
      <TanStackDevtools
        config={{
          position: "bottom-right",
        }}
        plugins={[
          {
            name: "TanStack Router",
            render: <TanStackRouterDevtoolsPanel />,
          },
        ]}
      />
    </>
  );
}
