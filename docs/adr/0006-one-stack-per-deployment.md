# One CloudFormation stack per Deployment

Each Local connector Deployment now owns a dedicated CloudFormation stack named `OpenCodeBazook-<deploymentId>` instead of all Deployments sharing the fixed `OpenCodeBazook` stack. Destroying or replacing one Deployment can therefore no longer destroy another Deployment's resources.

## Status

accepted (2026-12-29)

## Context

Every Deployment targeted the same `OpenCodeBazook` stack, so deploying again updated the live stack. Only the latest succeeded Deployment corresponded to live resources: destroying the stack from an older Deployment record would destroy the current Deployment's resources. Default resource names also collided across Deployments: bucket `opencode-bazook-<account>`, secrets parameter `/opencode-bazook/<instanceName>/secrets.env`, Tailscale auth key parameter `/opencode-bazook/<instanceName>/tailscale-auth-key`, EC2 key pair `<instanceName>-key`, and DLM snapshot policies matched every volume tagged `project=opencode-bazook` and `managed-by=cdk`.

## Decision

- **Deployment owns a stack.** Every Deployment creates one stack named `OpenCodeBazook-<deploymentId>`. The Local connector generates the Deployment id (lowercase UUID) and exposes the generated stack name as `stackId`. `stackId` is removed from `DeploymentRequest`; snapshots and summaries keep exposing it.
- **Uniform identity everywhere.** Every deployment path, including manual CDK CLI synthesis/deploy, requires `deploymentId` as a lowercase UUID in infra config/context. There is no legacy naming fallback. The stack name is always `OpenCodeBazook-<deploymentId>`.
- **Namespaced defaults.** Deployment derived defaults all use the Deployment id: bucket `opencode-bazook-<deploymentId>`, secrets parameter `/opencode-bazook/<deploymentId>/secrets.env`, Tailscale auth key parameter `/opencode-bazook/<deploymentId>/tailscale-auth-key`, and key pair `opencode-bazook-<deploymentId>-key`. `instanceName` remains a display name/tag and may repeat across Deployments. Explicit request overrides remain operator responsibility.
- **Scoped snapshots.** Resources carry `deployment=<deploymentId>` alongside `project=opencode-bazook` and `managed-by=cdk`; each stack's DLM policy targets the Deployment-scoped tags so policies snapshot only their own volume.
- **Uniqueness of access identity is operator-owned.** Hostnames, Route 53 record names, and Tailscale hostnames must be unique per Deployment; this slice neither enforces cross-stack uniqueness nor retains DNS records on destroy.
- **Boundaries kept for this slice.** Concurrency stays single-flight (at most one active Deployment per connector). Deployment records remain in memory without restart discovery/persistence. A failed create/rollback stack remains for diagnostics and manual cleanup but no longer blocks the next Deployment. Existing manually deployed `OpenCodeBazook` stacks are untouched. Destroy/cancel behavior and deployment history UI remain follow-up work. Client changes are limited to copy/label updates for the per-Deployment stack.

## Consequences

Naming and ownership become hard to change later because CloudFormation stack names, S3 bucket names, SSM parameter paths, EC2 key pair names, and DLM tags are persisted in AWS. Deploying the form again creates a new independent stack rather than updating an existing one; old Deployments keep running until a future destroy slice targets their own stack. The Deployment id is now required for every synthesis path, breaking the previous fixed `OpenCodeBazook` stack/default-name behavior in one step.
