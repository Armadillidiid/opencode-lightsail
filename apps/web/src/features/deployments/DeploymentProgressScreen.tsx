import { useNavigate } from "@tanstack/react-router";
import { DeploymentProgressView } from "./DeploymentProgressView.tsx";
import { useDeploymentProgress } from "./hooks/use-deployment-progress.ts";

export function DeploymentProgressScreen({ id }: { readonly id: string }) {
  const navigate = useNavigate();
  const { progress, retry } = useDeploymentProgress(id);

  return (
    <DeploymentProgressView
      id={id}
      progress={progress}
      onRetry={retry}
      onNewDeployment={() => {
        void navigate({ to: "/" });
      }}
    />
  );
}
