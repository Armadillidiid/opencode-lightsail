import { AlertTriangle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert.tsx";
import {
  DefaultConfirmPhrase,
  TypedConfirmDialog,
} from "#/components/typed-confirm-dialog.tsx";
import { DeleteDeploymentWarning, describeDeletionError } from "../deletion.ts";

export interface DeploymentDeleteDialogProps {
  readonly open: boolean;
  readonly deploymentId: string | undefined;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: (deploymentId: string) => Promise<void>;
}

export function DeploymentDeleteDialog({
  open,
  deploymentId,
  onOpenChange,
  onConfirm,
}: DeploymentDeleteDialogProps) {
  return (
    <TypedConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Delete deployment?"
      description={
        deploymentId === undefined
          ? ""
          : `This starts asynchronous deletion of the CloudFormation stack for deployment ${deploymentId}.`
      }
      warning={
        <Alert>
          <AlertTriangle className="size-4" aria-hidden="true" />
          <AlertTitle>Retained resources remain</AlertTitle>
          <AlertDescription>{DeleteDeploymentWarning}</AlertDescription>
        </Alert>
      }
      confirmPhrase={DefaultConfirmPhrase}
      confirmLabel="Delete"
      pendingLabel="Starting deletion"
      onConfirm={async () => {
        if (deploymentId === undefined) {
          return;
        }
        try {
          await onConfirm(deploymentId);
        } catch (error) {
          throw new Error(describeDeletionError(error));
        }
      }}
    />
  );
}
