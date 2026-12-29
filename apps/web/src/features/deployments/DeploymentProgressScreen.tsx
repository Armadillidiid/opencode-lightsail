import { useAtomRefresh } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { listDeploymentsAtom } from "#/lib/connector.ts";
import { DeploymentDeleteDialog } from "./components/DeploymentDeleteDialog.tsx";
import {
  deploymentListTarget,
  newDeploymentTarget,
} from "./deployment-routes.ts";
import { DeploymentProgressView } from "./DeploymentProgressView.tsx";
import { useDeletionDialog } from "./hooks/use-deletion-dialog.ts";
import { useDeploymentProgress } from "./hooks/use-deployment-progress.ts";
import { useRevealDeploymentPassword } from "./hooks/use-reveal-deployment-password.ts";

export function DeploymentProgressScreen({ id }: { readonly id: string }) {
  const navigate = useNavigate();
  const { progress, retry } = useDeploymentProgress(id);
  const onRevealPassword = useRevealDeploymentPassword();
  const refreshList = useAtomRefresh(listDeploymentsAtom);
  const { targetId, openDeleteDialog, closeDeleteDialog, confirmDelete } =
    useDeletionDialog({
      onDeleted: () => {
        refreshList();
        void navigate(deploymentListTarget);
      },
    });

  return (
    <>
      <DeploymentProgressView
        id={id}
        progress={progress}
        onRetry={retry}
        onBackToList={() => {
          void navigate(deploymentListTarget);
        }}
        onNewDeployment={() => {
          void navigate(newDeploymentTarget);
        }}
        onRevealPassword={onRevealPassword}
        onDelete={() => {
          openDeleteDialog(id);
        }}
      />
      {targetId !== undefined && (
        <DeploymentDeleteDialog
          deploymentId={targetId}
          onOpenChange={(open) => {
            if (!open) {
              closeDeleteDialog();
            }
          }}
          onConfirm={confirmDelete}
        />
      )}
    </>
  );
}
