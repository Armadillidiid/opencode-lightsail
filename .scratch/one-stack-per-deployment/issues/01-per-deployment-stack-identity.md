# 01: Per-Deployment stack identity and namespaced AWS resources

**What to build:** Every synthesis path requires a lowercase-UUID Deployment id and builds a complete stack named `OpenCodeBazook-<deploymentId>` with all default resource names derived from that id: backup bucket, Secrets parameter, Tailscale auth key parameter, EC2 key pair. Every tagged resource and root volume carries a `deployment=<deploymentId>` tag, and the DLM snapshot policy targets only its own Deployment's tagged volume. Missing or invalid ids fail validation with no legacy fallback.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Manual CDK synthesis/deploy and in-process synthesis require `deploymentId` as a lowercase UUID and reject missing or malformed values.
- [ ] The stack name is always `OpenCodeBazook-<deploymentId>`; no fixed `OpenCodeBazook` stack name or legacy default resource naming remains.
- [ ] Bucket, Secrets parameter, Tailscale auth key parameter, and key pair defaults derive from `deploymentId`; explicit overrides still work; `instanceName` remains a display/tag name.
- [ ] Tagged resources and root EBS volume carry `deployment=<deploymentId>`; DLM target tags include it so two stacks' policies target distinct volumes.
- [ ] Bootstrap signal/user-data stack names use the generated stack name.
- [ ] Infra config, stack, builder, and user-data tests cover required id validation, derived names, overrides, tags, and dynamic stack names.
