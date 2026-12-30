import { classifyConnectorFailure } from "@opencode-bazook/client-runtime/connector/failure";
import type {
  ConnectorConflictKind,
  DeploymentDeletion,
  DeploymentDeletionState,
  DeploymentSnapshot,
  DeploymentStatus,
  DeploymentSummary,
} from "@opencode-bazook/contracts";
import { describeDeploymentError } from "./deployment-submit.ts";

const RetainedResources =
  "the backup bucket and backups, EBS snapshots, and the Secrets parameter";

export const DeleteDeploymentWarning =
  "CloudFormation stack deletion removes stack-managed infrastructure. Retained resources remain: " +
  RetainedResources +
  ".";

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
      "CloudFormation stack deletion is in progress. Retained resources remain: " +
      RetainedResources +
      ".",
  },
  deleted: {
    label: "Deleted",
    title: "Deployment deleted",
    message:
      "The CloudFormation stack was deleted. Retained resources remain: " +
      RetainedResources +
      ".",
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

const deletionConflictFallbacks: Record<ConnectorConflictKind, string> = {
  active_operation:
    "Another deployment or deletion is active. Wait for it to finish, then retry deletion.",
  deployment_not_deletable:
    "Only succeeded or failed deployments can be deleted.",
  deletion_in_progress: "Deletion is already in progress.",
  already_deleted: "This deployment was already deleted.",
};

export const describeDeletionError = (error: unknown): string => {
  const failure = classifyConnectorFailure(error);
  switch (failure.category) {
    case "conflict": {
      const message = failure.message.trim();
      if (message.length > 0) {
        return message;
      }
      return deletionConflictFallbacks[failure.kind ?? "active_operation"];
    }
    case "not_found":
      return "The deployment could not be found. It may have been removed.";
    default:
      return describeDeploymentError(error);
  }
};
