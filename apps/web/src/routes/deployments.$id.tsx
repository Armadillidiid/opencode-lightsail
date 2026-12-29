import { createFileRoute } from "@tanstack/react-router";
import { AuthenticatedShell } from "#/features/app/AuthenticatedApp.tsx";
import { RequireConnectorSession } from "#/features/app/RequireConnectorSession.tsx";
import { DeploymentProgressScreen } from "#/features/deployments/DeploymentProgressScreen.tsx";

export const Route = createFileRoute("/deployments/$id")({
  component: DeploymentRoute,
});

function DeploymentRoute() {
  const { id } = Route.useParams();

  return (
    <RequireConnectorSession>
      <AuthenticatedShell>
        <DeploymentProgressScreen id={id} />
      </AuthenticatedShell>
    </RequireConnectorSession>
  );
}
