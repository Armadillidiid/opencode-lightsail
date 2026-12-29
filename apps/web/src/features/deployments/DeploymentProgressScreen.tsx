import { useNavigate } from "@tanstack/react-router";
import {
  deploymentListTarget,
  newDeploymentTarget,
} from "./deployment-routes.ts";
import { DeploymentProgressView } from "./DeploymentProgressView.tsx";
import { useDeploymentProgress } from "./hooks/use-deployment-progress.ts";
import { useRevealDeploymentPassword } from "./hooks/use-reveal-deployment-password.ts";

export function DeploymentProgressScreen({ id }: { readonly id: string }) {
  const navigate = useNavigate();
  const { progress, retry } = useDeploymentProgress(id);
  const onRevealPassword = useRevealDeploymentPassword();

  return (
    <DeploymentProgressView
      id={id}
      progress={progress}
      onRetry={retry}
      onBackToList={() => {
        void navigate(deploymentListTarget());
      }}
      onNewDeployment={() => {
        void navigate(newDeploymentTarget());
      }}
      onRevealPassword={onRevealPassword}
    />
  );
}
