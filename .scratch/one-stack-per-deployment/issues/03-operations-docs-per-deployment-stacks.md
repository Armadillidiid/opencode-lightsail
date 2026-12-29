# 03: Operations and architecture docs for per-Deployment stacks

**What to build:** Documentation and runbook flows describe the per-Deployment stack model end to end: required `deploymentId` for manual CDK commands, Deployment-id-derived resource names and placeholders, DLM tag scoping, operator-owned hostname/Route 53/Tailscale uniqueness, failed-stack diagnostic/manual cleanup, legacy `OpenCodeBazook` stack handling, and the unchanged single-flight/in-memory/destroy boundaries.

**Blocked by:** 01 - Per-Deployment stack identity and namespaced AWS resources, 02 - Connector and Client create one stack per Deployment

**Status:** ready-for-agent

- [ ] Architecture and README describe per-Deployment stack naming, namespaced defaults, scoped snapshot tags, and operator-owned access identity uniqueness.
- [ ] Every manual CLI/runbook example supplies a lowercase-UUID `deploymentId` and uses matching stack/resource names.
- [ ] Runbook explains failed-stack manual cleanup, legacy `OpenCodeBazook` stack handling, and that destroy/history/persistence are follow-up work.
- [ ] Provisioning and deployment-form plans no longer claim the single fixed stack is current behavior; ADR 0006 and glossary references stay consistent.
- [ ] Repository format check passes.
