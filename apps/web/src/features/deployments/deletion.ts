import {
  ConnectorConflict,
  ConnectorNotFound,
} from "@opencode-bazook/client-runtime";
import type {
  DeploymentDeletion,
  DeploymentDeletionState,
  DeploymentSnapshot,
  DeploymentStatus,
  DeploymentSummary,
} from "@opencode-bazook/contracts";
import { describeDeploymentError } from "./deployment-submit.ts";

export const DeleteDeploymentWarning =
  "CloudFormation stack deletion removes stack-managed infrastructure. Retained resources remain: the backup bucket and its backups, EBS snapshots, and the Secrets parameter.";

export const deletionStateLabel = (state: DeploymentDeletionState): string => {
  switch (state) {
    case "none":
      return "Not deleted";
    case "deleting":
      return "Deleting";
    case "deleted":
      return "Deleted";
    case "failed":
      return "Deletion failed";
  }
};

export const deletionStateTitle = (state: DeploymentDeletionState): string => {
  switch (state) {
    case "none":
      return "Deletion not started";
    case "deleting":
      return "Deleting stack";
    case "deleted":
      return "Deployment deleted";
    case "failed":
      return "Deletion failed";
  }
};

export const deletionStateMessage = (deletion: DeploymentDeletion): string => {
  switch (deletion.state) {
    case "none":
      return "This deployment has not been deleted.";
    case "deleting":
      return "CloudFormation stack deletion is in progress. Retained resources (backup bucket and backups, EBS snapshots, and the Secrets parameter) remain.";
    case "deleted":
      return "The CloudFormation stack was deleted. Retained resources remain: the backup bucket and backups, EBS snapshots, and the Secrets parameter.";
    case "failed":
      return "CloudFormation stack deletion failed. You can retry deletion from this page.";
  }
};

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

export const describeDeletionError = (error: unknown): string => {
  if (error instanceof ConnectorConflict) {
    switch (error.kind) {
      case "deletion_in_progress":
        return "Deletion is already in progress.";
      case "already_deleted":
        return "This deployment was already deleted.";
      case "active_deployment":
      case "active_operation":
      case "active_deletion":
        return "Another deployment or deletion is active. Wait for it to finish, then retry deletion.";
      default:
        return error.message;
    }
  }
  if (error instanceof ConnectorNotFound) {
    return "The deployment could not be found. It may have been removed.";
  }
  return describeDeploymentError(error);
};
