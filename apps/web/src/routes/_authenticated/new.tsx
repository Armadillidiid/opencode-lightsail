import { createFileRoute } from "@tanstack/react-router";
import { DeploymentForm } from "#/features/deployments/DeploymentForm.tsx";

export const Route = createFileRoute("/_authenticated/new")({
  component: NewDeploymentRoute,
});

function NewDeploymentRoute() {
  return <DeploymentForm />;
}
