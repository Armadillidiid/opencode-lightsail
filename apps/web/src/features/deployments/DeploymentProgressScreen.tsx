import { useAtomRefresh } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { listDeploymentsAtom } from "#/lib/connector.ts";
import { DeploymentDeleteDialog } from "./components/DeploymentDeleteDialog.tsx";
import {
  deploymentListTarget,
  newDeploymentTarget,
} from "./deployment-routes.ts";
import { DeploymentProgressView } from "./DeploymentProgressView.tsx";
import { useDeleteDeployment } from "./hooks/use-delete-deployment.ts";
import { useDeploymentProgress } from "./hooks/use-deployment-progress.ts";
import { useRevealDeploymentPassword } from "./hooks/use-reveal-deployment-password.ts";

export function DeploymentProgressScreen({ id }: { readonly id: string }) {
  const navigate = useNavigate();
  const { progress, retry } = useDeploymentProgress(id);
  const onRevealPassword = useRevealDeploymentPassword();
  const deleteDeployment = useDeleteDeployment();
  const refreshList = useAtomRefresh(listDeploymentsAtom);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  return (
    <>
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
        onDelete={() => {
          setDeleteDialogOpen(true);
        }}
      />
      <DeploymentDeleteDialog
        open={deleteDialogOpen}
        deploymentId={id}
        onOpenChange={setDeleteDialogOpen}
        onConfirm={async (deploymentId) => {
          await deleteDeployment(deploymentId);
          refreshList();
          void navigate(deploymentListTarget());
        }}
      />
    </>
  );
}
