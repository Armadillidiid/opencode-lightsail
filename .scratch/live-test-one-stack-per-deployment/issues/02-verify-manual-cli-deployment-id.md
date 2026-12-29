# 02: Verify manual CDK CLI deploymentId enforcement

**What to build:** Live synthesis using default AWS credentials verifies that missing or malformed `deploymentId` is rejected, and a valid lowercase UUID produces the `OpenCodeBazook-<deploymentId>` stack with namespaced defaults and deployment tags. No stack is deployed to AWS.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Manual `synth` without `deploymentId` fails with a context error before creating resources.
- [ ] Manual `synth` with a non-UUID `deploymentId` fails with a context error.
- [ ] Manual `synth` with a valid lowercase UUID succeeds and uses the default credential chain (account/region environment and no `--profile`).
- [ ] Manifest/template shows stack `OpenCodeBazook-<deploymentId>`, bucket `opencode-bazook-<deploymentId>`, Secrets parameter `/opencode-bazook/<deploymentId>/secrets.env`, key pair `opencode-bazook-<deploymentId>-key`, and `deployment=<deploymentId>` tags.
- [ ] Generated `cdk.out` is cleaned up and evidence recorded.
