# 04: Verify stack deletion isolation and clean up live resources

**What to build:** Manually delete Deployment A's CloudFormation stack and verify Deployment B remains healthy while A's retained bucket and Secrets parameter survive. Then delete Deployment B's stack and remove every test-owned retained resource and local process, recording cleanup evidence.

**Blocked by:** 01 - Verify default-credential connector Deployment A, 03 - Verify second Deployment isolation and scoping

**Status:** ready-for-agent

- [ ] Deleting `OpenCodeBazook-<DEP_A>` succeeds and Deployment B's stack, bucket, and Instance remain healthy and intact.
- [ ] A's retained S3 bucket and `/opencode-bazook/<DEP_A>/secrets.env` still exist after stack deletion.
- [ ] Deleting `OpenCodeBazook-<DEP_B>` succeeds.
- [ ] All test-owned buckets are emptied and deleted, test-owned SSM parameters deleted, and any test-tagged DLM snapshots removed.
- [ ] No `OpenCodeBazook-*` test stacks remain; any legacy `OpenCodeBazook` stack is untouched.
- [ ] Connector stopped, temporary files removed, and cleanup evidence recorded.
