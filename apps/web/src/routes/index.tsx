import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { createFileRoute } from "@tanstack/react-router";
import { AuthenticatedApp } from "#/features/app/AuthenticatedApp.tsx";
import { ConnectorConnectPage } from "#/features/connector/ConnectorConnectPage.tsx";
import { rootViewForConnectorState } from "#/features/connector/route-gate.ts";
import {
  connectorStateAtom,
  initializeConnectorAtom,
} from "#/lib/connector.ts";

export const Route = createFileRoute("/")({ component: Home });

function Home() {
  useAtomMount(initializeConnectorAtom);
  const state = useAtomValue(connectorStateAtom);

  return rootViewForConnectorState(state) === "app" ? (
    <AuthenticatedApp />
  ) : (
    <ConnectorConnectPage />
  );
}
