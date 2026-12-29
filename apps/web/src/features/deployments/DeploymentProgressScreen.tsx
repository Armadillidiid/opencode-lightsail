import { useAtomRefresh } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { AlertTriangle } from "lucide-react";
import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert.tsx";
import { TypedConfirmDialog } from "#/components/typed-confirm-dialog.tsx";
import { listDeploymentsAtom } from "#/lib/connector.ts";
import { DeleteDeploymentWarning, describeDeletionError } from "./deletion.ts";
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
      <TypedConfirmDialog
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        title="Delete deployment?"
        description={`This starts asynchronous deletion of the CloudFormation stack for deployment ${id}.`}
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
          try {
            await deleteDeployment(id);
          } catch (error) {
            throw new Error(describeDeletionError(error));
          }
          refreshList();
          void navigate(deploymentListTarget());
        }}
      />
    </>
  );
}
