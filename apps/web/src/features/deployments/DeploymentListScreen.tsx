import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { deleteDeploymentAtom, listDeploymentsAtom } from "#/lib/connector.ts";
import { DeploymentDeleteDialog } from "./components/DeploymentDeleteDialog.tsx";
import { DeploymentListView } from "./DeploymentListView.tsx";
import {
  deploymentProgressTarget,
  newDeploymentTarget,
} from "./deployment-routes.ts";
import {
  useDeleteDeployment,
  type DeleteDeploymentAtom,
} from "./hooks/use-delete-deployment.ts";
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
  const deleteDeployment = useDeleteDeployment(deleteAtom);
  const [deleteTargetId, setDeleteTargetId] = useState<string | undefined>(
    undefined,
  );

  return (
    <>
      <DeploymentListView
        state={state}
        onRetry={retry}
        onCreate={() => {
          void navigate(newDeploymentTarget());
        }}
        onOpenDeployment={(id) => {
          void navigate(deploymentProgressTarget(id));
        }}
        onDelete={(id) => {
          setDeleteTargetId(id);
        }}
      />
      <DeploymentDeleteDialog
        open={deleteTargetId !== undefined}
        deploymentId={deleteTargetId}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTargetId(undefined);
          }
        }}
        onConfirm={async (id) => {
          const snapshot = await deleteDeployment(id);
          applyDeletionSnapshot(snapshot);
          refresh();
        }}
      />
    </>
  );
}
