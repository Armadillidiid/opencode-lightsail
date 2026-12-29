import { createFileRoute } from "@tanstack/react-router";
import { AuthenticatedShell } from "#/features/app/AuthenticatedApp.tsx";
import { RequireConnectorSession } from "#/features/app/RequireConnectorSession.tsx";
import { DeploymentForm } from "#/features/deployments/DeploymentForm.tsx";

export const Route = createFileRoute("/new")({ component: NewDeploymentRoute });

function NewDeploymentRoute() {
  return (
    <RequireConnectorSession>
      <AuthenticatedShell>
        <DeploymentForm />
      </AuthenticatedShell>
    </RequireConnectorSession>
  );
}
