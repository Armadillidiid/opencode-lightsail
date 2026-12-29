# 02: Connector and Client create one stack per Deployment

**What to build:** The Local connector generates a Deployment id, injects it as `deploymentId` into infra config, and deploys a dedicated `OpenCodeBazook-<deploymentId>` stack for every Deployment. Deployment requests no longer carry `stackId`; snapshots and summaries expose the generated stack name. Password reveal precheck/read uses the Deployment's namespaced Secrets parameter. The Client form no longer sends `stackId`, the Review step describes a per-Deployment stack instead of a fixed stack, and progress still shows the generated stack name.

**Blocked by:** 01 - Per-Deployment stack identity and namespaced AWS resources

**Status:** ready-for-agent

- [ ] A Deployment request containing `stackId` is rejected; `DeploymentRequest` has no `stackId` field while snapshots/summaries still expose `stackId`.
- [ ] A successful Deployment creates and targets `OpenCodeBazook-<id>`; its outputs, events, and password reveal refer to that Deployment's own stack and namespaced resources.
- [ ] Two Deployments produce distinct stack names and namespaced defaults; single-flight 409 behavior, in-memory retention, and no restart recovery remain unchanged.
- [ ] Failed Deployment rollback leaves the failed stack identifiable for diagnostics/manual cleanup without blocking the next Deployment.
- [ ] The Client form submits no `stackId`, Review copy no longer names a fixed stack, and progress displays the generated `stackId`.
- [ ] Contracts, server, client-runtime, and web tests pass with UUID Deployment ids and generated stack names.
