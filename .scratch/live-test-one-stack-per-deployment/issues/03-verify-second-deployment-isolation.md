# 03: Verify second Deployment isolation and scoping

**What to build:** With Deployment A succeeded, deploy Deployment B using the same access mode and default `instanceName`, proving stacks and derived resources are namespaced by Deployment id rather than `instanceName`. Verify both Deployments remain independent, snapshot policies scope only their own volumes, summaries list both generated stack ids, and B has its own one-time password reveal. Leave both Deployments running for ticket 04.

**Blocked by:** 01 - Verify default-credential connector Deployment A

**Status:** ready-for-agent

- [ ] Deployment B succeeds with a distinct lowercase-UUID id and distinct `stackId` despite the same `instanceName`.
- [ ] B's bucket, Secrets parameter, and key pair use `DEP_B`; A's corresponding resources remain intact.
- [ ] Root-volume tags and DLM policy target tags distinguish `deployment=<DEP_A>` from `deployment=<DEP_B>`; both stacks are `CREATE_COMPLETE`.
- [ ] `GET /deployments` lists B newest first with both generated stack ids and no events, outputs, or password-reveal state.
- [ ] B's one-time password reveal is available once against its own Secrets parameter; A's reveal state is unchanged; no secret is printed or logged.
- [ ] `DEP_B` and evidence recorded; both Deployments left running for ticket 04.
