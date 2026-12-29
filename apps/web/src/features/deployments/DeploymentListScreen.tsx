import { useNavigate } from "@tanstack/react-router";
import { DeploymentListView } from "./DeploymentListView.tsx";
import {
  deploymentProgressTarget,
  newDeploymentTarget,
} from "./deployment-routes.ts";
import { useDeploymentList } from "./hooks/use-deployment-list.ts";

export function DeploymentListScreen() {
  const navigate = useNavigate();
  const { state, retry } = useDeploymentList();

  return (
    <DeploymentListView
      state={state}
      onRetry={retry}
      onCreate={() => {
        void navigate(newDeploymentTarget());
      }}
      onOpenDeployment={(id) => {
        void navigate(deploymentProgressTarget(id));
      }}
    />
  );
}
