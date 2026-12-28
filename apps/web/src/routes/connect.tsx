import { createFileRoute } from "@tanstack/react-router";
import { ConnectorConnectPage } from "#/features/connector/ConnectorConnectPage.tsx";

export const Route = createFileRoute("/connect")({
  component: ConnectorConnectPage,
});
