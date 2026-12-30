import { useAtomValue } from "@effect/atom-react";
import { createFileRoute } from "@tanstack/react-router";
import { AuthenticatedApp } from "#/features/app/AuthenticatedApp.tsx";
import { ConnectGate } from "#/features/connector/ConnectGate.tsx";
import { deriveConnectorLifecycle } from "@opencode-bazook/client-runtime/connector/lifecycle";
import { connectorStateAtom } from "#/lib/connector.ts";

export const Route = createFileRoute("/")({ component: Home });

function Home() {
  const state = useAtomValue(connectorStateAtom);

  return deriveConnectorLifecycle(state).route.rootView === "app" ? (
    <AuthenticatedApp />
  ) : (
    <ConnectGate />
  );
}
