# 01: Verify default-credential connector Deployment A

**What to build:** Live verification of the primary Local connector path using the default AWS credential chain: identity matches `aws sts get-caller-identity`, invalid request identity fields are rejected, Deployment A succeeds on its own stack, single-flight returns 409 while active, and all per-Deployment resources, tags, snapshot scoping, and one-time password reveal behave correctly. Record `DEP_A` and evidence; leave Deployment A running for later isolation checks.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Connector starts with default credentials (no `--profile`; profile prompt left blank) and `GET /aws/identity` matches `aws sts get-caller-identity` (`profile` null unless an env profile is set).
- [ ] `POST /deployments` carrying `stackId` returns 400; carrying `deploymentId` returns 400.
- [ ] While Deployment A is active, a second `POST /deployments` returns 409 and creates no id.
- [ ] Deployment A succeeds with `stackId` `OpenCodeBazook-<DEP_A>` and outputs including `BucketName` `opencode-bazook-<DEP_A>`.
- [ ] Stack, bucket, Secrets parameter `/opencode-bazook/<DEP_A>/secrets.env`, key pair `opencode-bazook-<DEP_A>-key`, root-volume tag `deployment=<DEP_A>`, and DLM policy target tags match.
- [ ] One-time password reveal succeeds once with `Cache-Control: no-store`, second attempt returns 409 `already_revealed`, and no password appears in snapshots, events, or logs.
- [ ] Evidence recorded and Deployment A left running for tickets 03 and 04.
