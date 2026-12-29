import type { DeploymentSnapshot } from "@opencode-bazook/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AlertTriangle } from "lucide-react";
import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert.tsx";
import { TypedConfirmDialog } from "#/components/typed-confirm-dialog.tsx";
import { deleteDeploymentAtom, listDeploymentsAtom } from "#/lib/connector.ts";
import { DeploymentListView } from "./DeploymentListView.tsx";
import { DeleteDeploymentWarning, describeDeletionError } from "./deletion.ts";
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
      <TypedConfirmDialog
        open={deleteTargetId !== undefined}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTargetId(undefined);
          }
        }}
        title="Delete deployment?"
        description={
          deleteTargetId === undefined
            ? ""
            : `This starts asynchronous deletion of the CloudFormation stack for deployment ${deleteTargetId}.`
        }
        warning={
          <Alert>
            <AlertTriangle className="size-4" aria-hidden="true" />
            <AlertTitle>Retained resources remain</AlertTitle>
            <AlertDescription>{DeleteDeploymentWarning}</AlertDescription>
          </Alert>
        }
        confirmPhrase="confirm"
        confirmLabel="Delete"
        pendingLabel="Starting deletion"
        onConfirm={async () => {
          if (deleteTargetId === undefined) {
            return;
          }
          let snapshot: DeploymentSnapshot;
          try {
            snapshot = await deleteDeployment(deleteTargetId);
          } catch (error) {
            throw new Error(describeDeletionError(error));
          }
          applyDeletionSnapshot(snapshot);
          refresh();
        }}
      />
    </>
  );
}
