import { createFileRoute } from "@tanstack/react-router";
import { DeploymentProgressScreen } from "#/features/deployments/DeploymentProgressScreen.tsx";

export const Route = createFileRoute("/_authenticated/deployments/$id")({
  component: DeploymentRoute,
});

function DeploymentRoute() {
  const { id } = Route.useParams();

  return <DeploymentProgressScreen id={id} />;
}
