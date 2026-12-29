import { Schema } from "effect";
import { PasswordRevealUnavailableReason } from "@opencode-bazook/contracts";

export const DeploymentConflictKind = Schema.Literals([
  "active_operation",
  "deployment_not_deletable",
  "deletion_in_progress",
  "already_deleted",
]);
export type DeploymentConflictKind = typeof DeploymentConflictKind.Type;

export class DeploymentNotFound extends Schema.TaggedError<DeploymentNotFound>()(
  "DeploymentNotFound",
  {
    message: Schema.String,
    deploymentId: Schema.String,
  },
) {}

export class DeploymentInvalidRequest extends Schema.TaggedError<DeploymentInvalidRequest>()(
  "DeploymentInvalidRequest",
  {
    message: Schema.String,
  },
) {}

export class DeploymentConflict extends Schema.TaggedError<DeploymentConflict>()(
  "DeploymentConflict",
  {
    message: Schema.String,
    kind: DeploymentConflictKind,
  },
) {}

export class RevealUnavailable extends Schema.TaggedError<RevealUnavailable>()(
  "RevealUnavailable",
  {
    message: Schema.String,
    reason: PasswordRevealUnavailableReason,
  },
) {}
