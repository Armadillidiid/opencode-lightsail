import { AlertTriangle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert.tsx";
import { TypedConfirmDialog } from "#/components/typed-confirm-dialog.tsx";
import { DeleteDeploymentWarning, describeDeletionError } from "../deletion.ts";

export interface DeploymentDeleteDialogProps {
  readonly deploymentId: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: (deploymentId: string) => Promise<void>;
}

export function DeploymentDeleteDialog({
  deploymentId,
  onOpenChange,
  onConfirm,
}: DeploymentDeleteDialogProps) {
  return (
    <TypedConfirmDialog
      open
      onOpenChange={onOpenChange}
      title="Delete deployment?"
      description={
        "This starts asynchronous deletion of the CloudFormation stack for deployment " +
        deploymentId +
        "."
      }
      warning={
        <Alert>
          <AlertTriangle className="size-4" aria-hidden="true" />
          <AlertTitle>Retained resources remain</AlertTitle>
          <AlertDescription>{DeleteDeploymentWarning}</AlertDescription>
        </Alert>
      }
      pendingLabel="Starting deletion"
      formatError={describeDeletionError}
      onConfirm={() => onConfirm(deploymentId)}
    />
  );
}
