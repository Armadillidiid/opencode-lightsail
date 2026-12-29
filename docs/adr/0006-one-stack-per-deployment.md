# One CloudFormation stack per Deployment

Each Local connector Deployment now owns a dedicated CloudFormation stack named `OpenCodeBazook-<deploymentId>` instead of all Deployments sharing the fixed `OpenCodeBazook` stack. Destroying or replacing one Deployment can therefore no longer destroy another Deployment's resources.

## Status

accepted (2026-12-29)

Amended (2026-12-29) for versioned canonical resource tags, browser request hardening, the Deployment list/default navigation, and asynchronous Deployment deletion. The one-stack-per-Deployment decision is unchanged.

## Context

Every Deployment targeted the same `OpenCodeBazook` stack, so deploying again updated the live stack. Only the latest succeeded Deployment corresponded to live resources: destroying the stack from an older Deployment record would destroy the current Deployment's resources. Default resource names also collided across Deployments: bucket `opencode-bazook-<account>`, secrets parameter `/opencode-bazook/<instanceName>/secrets.env`, Tailscale auth key parameter `/opencode-bazook/<instanceName>/tailscale-auth-key`, EC2 key pair `<instanceName>-key`, and DLM snapshot policies matched every volume tagged `project=opencode-bazook` and `managed-by=cdk`.

## Decision

- **Deployment owns a stack.** Every Deployment creates one stack named `OpenCodeBazook-<deploymentId>`. The Local connector generates the Deployment id (lowercase UUID) and exposes the generated stack name as `stackId`. `stackId` is removed from `DeploymentRequest`; snapshots and summaries keep exposing it.
- **Uniform identity everywhere.** Every deployment path, including manual CDK CLI synthesis/deploy, requires `deploymentId` as a lowercase UUID in infra config/context. There is no legacy naming fallback. The stack name is always `OpenCodeBazook-<deploymentId>`.
- **Namespaced defaults.** Deployment derived defaults all use the Deployment id: bucket `opencode-bazook-<deploymentId>`, secrets parameter `/opencode-bazook/<deploymentId>/secrets.env`, Tailscale auth key parameter `/opencode-bazook/<deploymentId>/tailscale-auth-key`, and key pair `opencode-bazook-<deploymentId>-key`. `instanceName` remains a display name/tag and may repeat across Deployments. Explicit request overrides remain operator responsibility.
- **Scoped snapshots.** Resources carry `project=opencode-bazook`, `managed-by=cdk`, `deployment=<deploymentId>`, and `opencode-bazook-version=<infra package version>` (with explicit exceptions for untaggable constructs documented in the architecture); each stack's DLM policy targets the canonical tags so policies snapshot only their own volume.
- **Uniqueness of access identity is operator-owned.** Hostnames, Route 53 record names, and Tailscale hostnames must be unique per Deployment; this decision neither enforces cross-stack uniqueness nor retains DNS records on destroy.
- **Boundaries.** Concurrency stays single-flight (at most one active Deployment or Deployment deletion per connector). Deployment records remain in memory without restart discovery/persistence. A failed create/rollback stack remains for diagnostics and manual cleanup but no longer blocks the next Deployment. Existing manually deployed `OpenCodeBazook` stacks are untouched. Deployment records store the target account, region, and profile internally for deletion and never expose them in snapshots, summaries, events, logs, or persisted state. The Deployment list/navigation and asynchronous Deployment deletion follow-up slices are implemented: the default authenticated screen lists recent Deployments, `/new` hosts the form, `/deployments/$id` shows details, and terminal Deployments delete only their own stack after typed confirmation with delete locking and retryable failure state. Cancellation of an in-flight Deployment and persistent history/restart discovery remain follow-up work.

## Consequences

Naming and ownership become hard to change later because CloudFormation stack names, S3 bucket names, SSM parameter paths, EC2 key pair names, and DLM tags are persisted in AWS. Deploying the form again creates a new independent stack rather than updating an existing one; old Deployments keep running until they are deleted from the Deployment list/details page or manually destroyed by targeting their own stack. The Deployment id is now required for every synthesis path, breaking the previous fixed `OpenCodeBazook` stack/default-name behavior in one step.
