import {
  ConnectorConflict,
  ConnectorNotFound,
} from "@opencode-bazook/client-runtime";
import {
  isConnectorConflictKind,
  type ConnectorConflictKind,
  type DeploymentDeletion,
  type DeploymentDeletionState,
  type DeploymentSnapshot,
  type DeploymentStatus,
  type DeploymentSummary,
} from "@opencode-bazook/contracts";
import { describeDeploymentError } from "./deployment-submit.ts";

export const DeleteDeploymentWarning =
  "CloudFormation stack deletion removes stack-managed infrastructure. Retained resources remain: the backup bucket and its backups, EBS snapshots, and the Secrets parameter.";

interface DeletionStatePresentation {
  readonly label: string;
  readonly title: string;
  readonly message: string;
}

const deletionStatePresentation = {
  none: {
    label: "Not deleted",
    title: "Deletion not started",
    message: "This deployment has not been deleted.",
  },
  deleting: {
    label: "Deleting",
    title: "Deleting stack",
    message:
      "CloudFormation stack deletion is in progress. Retained resources (backup bucket and backups, EBS snapshots, and the Secrets parameter) remain.",
  },
  deleted: {
    label: "Deleted",
    title: "Deployment deleted",
    message:
      "The CloudFormation stack was deleted. Retained resources remain: the backup bucket and backups, EBS snapshots, and the Secrets parameter.",
  },
  failed: {
    label: "Deletion failed",
    title: "Deletion failed",
    message:
      "CloudFormation stack deletion failed. You can retry deletion from this page.",
  },
} as const satisfies Record<DeploymentDeletionState, DeletionStatePresentation>;

export const deletionStateLabel = (state: DeploymentDeletionState): string =>
  deletionStatePresentation[state].label;

export const deletionStateTitle = (state: DeploymentDeletionState): string =>
  deletionStatePresentation[state].title;

export const deletionStateMessage = (deletion: DeploymentDeletion): string =>
  deletionStatePresentation[deletion.state].message;

const canDeleteDeploymentState = (
  status: DeploymentStatus,
  deletion: DeploymentDeletion,
): boolean =>
  (status === "succeeded" || status === "failed") &&
  (deletion.state === "none" || deletion.state === "failed");

export const canDeleteDeployment = (snapshot: DeploymentSnapshot): boolean =>
  canDeleteDeploymentState(snapshot.status, snapshot.deletion);

export const canDeleteDeploymentSummary = (
  summary: DeploymentSummary,
): boolean => canDeleteDeploymentState(summary.status, summary.deletion);

const deletionConflictMessages: Record<ConnectorConflictKind, string> = {
  deletion_in_progress: "Deletion is already in progress.",
  already_deleted: "This deployment was already deleted.",
  active_deployment:
    "Another deployment or deletion is active. Wait for it to finish, then retry deletion.",
  active_operation:
    "Another deployment or deletion is active. Wait for it to finish, then retry deletion.",
  active_deletion:
    "Another deployment or deletion is active. Wait for it to finish, then retry deletion.",
};

export const describeDeletionError = (error: unknown): string => {
  if (error instanceof ConnectorConflict) {
    return isConnectorConflictKind(error.kind)
      ? deletionConflictMessages[error.kind]
      : error.message;
  }
  if (error instanceof ConnectorNotFound) {
    return "The deployment could not be found. It may have been removed.";
  }
  return describeDeploymentError(error);
};
