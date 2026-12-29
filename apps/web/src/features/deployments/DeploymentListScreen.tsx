import { useNavigate } from "@tanstack/react-router";
import { deleteDeploymentAtom, listDeploymentsAtom } from "#/lib/connector.ts";
import { DeploymentDeleteDialog } from "./components/DeploymentDeleteDialog.tsx";
import { DeploymentListView } from "./DeploymentListView.tsx";
import {
  deploymentProgressTarget,
  newDeploymentTarget,
} from "./deployment-routes.ts";
import { useDeletionDialog } from "./hooks/use-deletion-dialog.ts";
import type { DeleteDeploymentAtom } from "./hooks/use-delete-deployment.ts";
import {
  useDeploymentList,
  type DeploymentListAtom,
} from "./hooks/use-deployment-list.ts";

export interface DeploymentListScreenProps {
  readonly atom?: DeploymentListAtom;
  readonly deleteAtom?: DeleteDeploymentAtom;
  readonly pollIntervalMs?: number;
}

export function DeploymentListScreen({
  atom = listDeploymentsAtom,
  deleteAtom = deleteDeploymentAtom,
  pollIntervalMs,
}: DeploymentListScreenProps) {
  const navigate = useNavigate();
  const { state, retry, refresh, applyDeletionSnapshot } = useDeploymentList(
    atom,
    pollIntervalMs === undefined ? {} : { pollIntervalMs },
  );
  const { targetId, openDeleteDialog, closeDeleteDialog, confirmDelete } =
    useDeletionDialog({
      deleteAtom,
      onDeleted: (snapshot) => {
        applyDeletionSnapshot(snapshot);
        refresh();
      },
    });

  return (
    <>
      <DeploymentListView
        state={state}
        onRetry={retry}
        onCreate={() => {
          void navigate(newDeploymentTarget);
        }}
        onOpenDeployment={(id) => {
          void navigate(deploymentProgressTarget(id));
        }}
        onDelete={openDeleteDialog}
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
