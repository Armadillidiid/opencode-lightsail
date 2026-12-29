# One stack per Deployment

Move the Local connector and manual CDK path from the shared fixed `OpenCodeBazook` stack to one dedicated CloudFormation stack per Deployment: `OpenCodeBazook-<deploymentId>`. This makes each Deployment independently destroyable later, removes colliding default bucket/parameter/key-pair names, and scopes DLM snapshot policies to each Deployment's own volume.

Recorded in [ADR 0006](../adr/0006-one-stack-per-deployment.md). [GLOSSARY.md](../../GLOSSARY.md) already reflects the per-Deployment naming model.

**Status update (2026-12-29):** Implemented. Follow-up Deployment management slices now also add versioned canonical resource tags (`opencode-bazook-version`), connector HTTP raw-target/request-site hardening, the Deployment list as the default authenticated screen with `/new` and `/deployments/$id` navigation, and asynchronous Deployment deletion with live status and retry. Statements below about deferred destroy/list UI describe the earlier slice and are superseded by those follow-ups.

## Decisions

- **One Deployment owns one stack.** Every Deployment creates a stack named `OpenCodeBazook-<deploymentId>`. The Local connector generates the Deployment id (lowercase UUID) and exposes the generated stack name as `stackId`.
- **No backward compatibility.** Every deployment path, including manual CDK CLI synthesis/deploy, requires `deploymentId` as a lowercase UUID in infra config/context. Missing or invalid ids fail validation. No legacy default names or stack-name fallback remain.
- **Contracts change.** Remove `DeploymentStackId` and `stackId` from `DeploymentRequest`. Snapshots and summaries keep exposing `stackId` as the generated stack name. Server injects `deploymentId` into infra config; it is never accepted as a request field.
- **Namespaced defaults.** Derived defaults use `deploymentId`:
  - bucket `opencode-bazook-<deploymentId>`;
  - secrets parameter `/opencode-bazook/<deploymentId>/secrets.env`;
  - Tailscale auth key parameter `/opencode-bazook/<deploymentId>/tailscale-auth-key`;
  - EC2 key pair `opencode-bazook-<deploymentId>-key`;
  - stack `OpenCodeBazook-<deploymentId>`.
    `instanceName` remains a display name/tag and may repeat across Deployments. Explicit request overrides remain operator responsibility.
- **Snapshot policy scoping.** Resource tags add `deployment=<deploymentId>` alongside `project=opencode-bazook` and `managed-by=cdk`; the DLM target tags include `deployment=<deploymentId>` so policies snapshots only their own Deployment's volume.
- **Operator-owned access uniqueness.** Hostnames, Route 53 record names, and Tailscale hostnames must be unique per Deployment. No cross-stack uniqueness validation and no DNS retain behavior in this slice.
- **Boundaries.** One active Deployment or Deployment deletion per connector. Records stay in memory with no restart discovery/persistence. A failed create/rollback stack remains for diagnostics and manual cleanup or connector deletion but no longer blocks the next Deployment. Existing manually deployed `OpenCodeBazook` stacks are left untouched.
- **Follow-up slices (implemented).** Per-Deployment stack ownership enables the implemented Deployment list/default navigation, details deletion, list deletion with live status, versioned canonical tags, and request hardening; deletion targets only the chosen Deployment's stack using its stored target metadata and retryable deletion state. Cancellation of an in-flight Deployment, persistent history/restart discovery, parallel Deployments, and SSE event streaming remain out of scope.

## Implementation

### Infrastructure config and stack

- Add `deploymentId` as a required CDK context/config field validated as a lowercase UUID (`8-4-4-4-12` hex). Add it to `ResolvedConfig`.
- Derive `bucketName`, `secretsParameterName`, `tailscale.authKeyParameterName`, and key pair name from `deploymentId` when not explicitly overridden. Validate the derived bucket name against the existing bucket-name pattern.
- Derive the stack id from `config.deploymentId` as `OpenCodeBazook-<deploymentId>`. Remove the `stackId` input/default from `buildOpenCodeBazookApp`; `packages/infra/bin/app.ts` requires `deploymentId` through normal config loading (for example `-c deploymentId=<uuid>`).
- Pass the Deployment id through stack tags so every tagged resource and the root EBS volume carry `deployment=<deploymentId>`; DLM policy `targetTags` includes the Deployment tag.
- Keep bootstrap signal/user-data behavior dynamic on the real `stack.stackName`; update tests/fixtures that hardcode `OpenCodeBazook` as the stack name or legacy default resource names.
- Update infra config/stack/builder/user-data tests for required UUID validation, derived names, explicit overrides, deployment tag scoping, and missing legacy fallback.

### Contracts, server, and Client

- Contracts: remove `DeploymentStackId` and `stackId` from `DeploymentRequest`; keep `stackId` on snapshots and summaries. Update contract and client-runtime tests; confirm a request carrying `stackId` is rejected as an unknown field.
- Server: generate the Deployment id before validation, pass `deploymentId` into config context, and set the record's `stackId` to `OpenCodeBazook-<id>`. Deploy, output retrieval, and password reveal precheck/read use that id-based config and stack name. Keep single-flight and in-memory retention unchanged.
- Update deployment request/service/HTTP/CDK-toolkit tests and fixtures to use valid UUID Deployment ids and expect generated `OpenCodeBazook-<id>` stack names and per-Deployment parameter/bucket names.
- Web: remove `stackId` from form state and submission; update Review step copy/labels to say each Deployment creates its own stack; keep showing generated `stackId` in progress. Update deployment-form/progress/UI and client-runtime fixtures/tests.
- Failed Deployment behavior stays as today (CloudFormation rollback leaves the failed stack shell for diagnostics) but uses a unique stack name so retries are not blocked.

### Documentation

- Update `docs/architecture.md`: per-Deployment stack identity, request contract without `stackId`, namespaced defaults, DLM `deployment` tag, hostname/Tailscale/Route 53 uniqueness operator ownership, failed stack cleanup note, legacy stack untouched.
- Update `docs/runbook.md`: every manual CLI command passes `deploymentId` (`-c deploymentId=<uuid>`), resource names/placeholders use the Deployment id, per-stack destroy/cleanup and failed-stack manual cleanup notes, legacy `OpenCodeBazook` note.
- Update `README.md` identity summary and `docs/plans/aws-cdk-provisioning.md` to mark the one-stack-per-Deployment future slice as implemented/superseded by ADR 0006.
- Update `docs/plans/deployment-form.md` fixed-stack references if they contradict the new behavior.

## Verification

- `pnpm typecheck`
- `pnpm lint`
- `pnpm format:check`
- `pnpm test`
- `pnpm --filter @opencode-bazook/server run build`
- `pnpm --filter @opencode-bazook/server run test:bin`
- `pnpm --filter @opencode-bazook/server run test:bin:artifact`
- Infra synth/config tests with a UUID `deploymentId` and rejection tests for missing/malformed ids; no real AWS calls in default tests.
