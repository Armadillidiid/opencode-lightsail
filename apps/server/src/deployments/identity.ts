import { stackNameFor } from "@opencode-bazook/infra";

/**
 * Connector-generated Deployment id together with the per-Deployment
 * CloudFormation stack name derived from it.
 */
export interface DeploymentIdentity {
  readonly id: string;
  readonly stackId: string;
}

export const createDeploymentIdentity = (
  deploymentId: string,
): DeploymentIdentity => ({
  id: deploymentId,
  stackId: stackNameFor(deploymentId),
});
