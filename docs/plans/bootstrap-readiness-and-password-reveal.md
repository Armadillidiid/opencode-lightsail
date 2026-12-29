# Bootstrap readiness gating and one-time password reveal

Plan for two changes in the deployment workflow: CloudFormation waits for first-boot bootstrap to succeed, and the frontend can display a newly generated OpenCode password once after a successful Deployment. SSM Session Manager, SSH/MOTD password display, and deployment update flows are out of scope.

## Decisions

- **Bootstrap readiness** is the full bootstrap script exiting successfully: packages and tools installed, secrets fetched, OpenCode loopback health passed, Caddy active or Tailscale Serve/Funnel applied, and cron enabled. It does not require external reachability of `OpenCodeUrl`.
- **CloudFormation waits** on the Instance's creation policy. The stack does not reach create-complete until the Instance signals success or failure.
- **Signal timeout is 10 minutes.** Bootstrap signals failure immediately on error and success only after full bootstrap completion. Early failure before the Instance can signal relies on the 10-minute timeout.
- **Failure rolls back.** A failed or timed-out signal rolls back and deletes the failed Instance. The Deployment ends failed.
- **Password ownership stays with the Instance.** First boot continues to generate `OPENCODE_PASSWORD` and write it to the Secrets parameter. The Local connector reads it only for a one-time reveal after success.
- **Reveal only a newly generated password.** Before deploy, the connector checks whether the Secrets parameter already exists. If it exists, no reveal slot is created. If the parameter check fails (for example missing `ssm:GetParameter` or decrypt permission), the Deployment still runs and succeeds, but reveal is unavailable with clear permission guidance.
- **Reveal is at-most-once.** A successful Deployment with a new password receives an ephemeral in-memory reveal slot. The succeeded screen shows an explicit "Reveal password once" button; clicking consumes the slot, displays the password with a copy action, and clears it. Before clicking, reload still allows reveal. After clicking, refresh/navigation/close never shows it again. Connector restart forgets unrevealed slots. No password is persisted by the connector, included in snapshots/events/logs, or stored in browser storage.
- **SSM/MOTD remain break-glass.** The Secrets parameter remains the persistent source for the Instance and operators; MOTD/SSH behavior is unchanged.
- **Frontend permission preflight is planned, not implemented in this slice.** It follows the read-only reachability model in `/tmp/opencode/handoff-remote-crew-permission-checks.md`: an aside in the form flow, read-only probes with warnings, not full permission verification; the first deploy remains the real permission test and exact AccessDenied actions are reported.

## Non-goals

- Do not enable account-wide DHMC or change SSM Session Manager IAM; existing stack profile/role is sufficient.
- Do not remove the password from MOTD or change SSH access.
- Do not add replacement/update deployment flows or persist Deployment records.
- Do not add credential write behavior to the Local connector; it only reads SSM for reveal.

## 1. CloudFormation waits for bootstrap

### Infrastructure

- In `packages/infra/lib/stack/instance.ts`, attach a CloudFormation `CreationPolicy.ResourceSignal` to the EC2 Instance: count `1`, timeout `PT10M`. Use the underlying `CfnInstance` creation policy (or `waitForResourceSignal(Duration.minutes(10))`) so the rendered template contains `CreationPolicy.ResourceSignal` with `Count: 1` and `Timeout: PT10M`.
- Add least-privilege instance-role permissions for the signal path, scoped to the deployment stack ARN:
  - `cloudformation:SignalResource`
  - `cloudformation:ListStackResources` (if the Instance resolves its logical resource ID at runtime)
- Keep `userDataCausesReplacement: true`; changing bootstrap content still replaces the Instance. This change replaces existing Instances on next deploy.
- Keep deployment rollback enabled (current `rollback: true`); CloudFormation failure deletes the failed Instance/stack resources.

### Signal transport from the Instance

CloudFormation's `SignalResource` API does not carry a free-form failure reason. The signal conveys SUCCESS or FAILURE; Deployment errors report the CloudFormation failure/timeout. Detailed bootstrap failure text remains in `/var/log/opencode-bootstrap.log`, which is lost when rollback deletes the Instance. Richer preserved diagnostics are out of scope.

Implementation approach:

- Pass the stack name as public bootstrap config (formerly the fixed `OpenCodeBazook` stack; now dynamic `OpenCodeBazook-<deploymentId>` per [ADR 0006](../adr/0006-one-stack-per-deployment.md); derive from the stack, not secret).
- Bootstrap resolves its own Instance ID via IMDSv2, finds the Instance logical resource ID with `aws cloudformation list-stack-resources` filtered by physical resource ID, then calls:
  `aws cloudformation signal-resource --stack-name <stack> --logical-resource-id <id> --unique-id <instance-id> --status SUCCESS|FAILURE --region <region>`.
- Add shared helpers in `packages/infra/assets/opencode-common.sh` (inlined into both bootstraps) for resolving the signal target once and signalling SUCCESS/FAILURE without logging secrets. Guard with a local "already signalled" flag so one failure path does not send multiple signals.
- In both `bootstrap.sh` and `bootstrap-tailscale.sh`, install an EXIT trap after setup starts:
  - exit code 0 and not signalled → signal SUCCESS;
  - non-zero and not signalled → signal FAILURE;
  - any existing failure/status logging continues; capture failure state before existing explicit `exit 1` calls.
- In the user-data stub (`packages/infra/lib/user-data/render.ts`), add a best-effort failure signal for errors after AWS CLI is available (download/checksum failure). Bootstrap owns the final success signal. Failures before AWS CLI exists rely on the 10-minute timeout.
- Keep the existing user-data stub size budget and shell-syntax tests.

### Deployment behavior and tests

- No new Deployment phase is required: the Deployment remains in `deploying` while Toolkit waits for the stack, then `finalizing` after outputs are fetched. Update UI/runbook wording so `deploying` covers first-boot bootstrap waiting.
- Infra tests: assert Instance `CreationPolicy` count/timeout; assert new IAM statements are scoped to the stack ARN and no wildcard/secret permissions; assert bootstrap scripts contain signal helpers/traps and shell syntax passes; assert user-data budget/size unchanged limits; cover Caddy and Tailscale bootstraps.
- Server tests: existing Toolkit fake covers deploy failure; add coverage that a CloudFormation creation failure surfaces as failed Deployment in `deploying`/existing last phase, and that stack rollback remains enabled in deploy options.

## 2. One-time password reveal

### Contracts and client runtime

- Add a protected endpoint to `packages/contracts/src/connectorHttp.ts`, for example `POST /deployments/:id/password/reveal`:
  - success: `{ password: string }` (new schema in `packages/contracts/src/deployment.ts`);
  - errors: existing `ConnectorUnauthorized`, `ConnectorForbidden`, `ConnectorNotFound`, plus a typed unavailable/conflict error or `ConnectorNotFound` with kind when no reveal is available, already revealed, or deployment not succeeded. Keep error messages non-secret.
- Extend `DeploymentSnapshot` with a non-secret reveal state, for example `passwordReveal: { available: true } | { available: false; reason: "not_succeeded" | "existing_parameter" | "permission_denied" | "unavailable" | "already_revealed" }`. This lets the succeeded screen show only the right affordance and guidance; it never carries the password.
- Extend `packages/client-runtime/src/connector/http.ts` (`ConnectorHttpShape`) with `revealDeploymentPassword(id)` and update client tests/cache usage.
- Ensure the reveal response is not cacheable and never logged. Verify request logging records method/redacted URL/status only and response bodies are not logged; add tests.

### Server: SSM adapter and reveal slot

- Add a small SSM adapter boundary in `apps/server/src/deployments/` (like `CdkToolkit`) with:
  - `getSecretsParameter({ region, profile, name })` using `@aws-sdk/client-ssm` `GetParameterCommand` with `WithDecryption` only for the post-success read; existence pre-check can use `WithDecryption: false` (still gated by `ssm:GetParameter`).
  - Use the existing credential chain helper for explicit profile/default chain; add `@aws-sdk/client-ssm` to `apps/server/package.json` runtime dependencies and workspace catalog if not already present.
- During Deployment run:
  1. Before invoking Toolkit deploy, resolve the Secrets parameter name from `config.secretsParameterName`.
  2. Best-effort check existence with SSM. `ParameterNotFound` → mark password may be new. Existing parameter → record `existing_parameter` and do not plan a reveal. Access denied/other error → record `permission_denied`/`unavailable`; continue deployment.
  3. If deploy succeeds and password may be new, read the parameter with decryption, parse only `OPENCODE_PASSWORD=` line using the same rules as `read_opencode_password` (`OPENCODE_PASSWORD=` prefix, strip CR), and store it only in an in-memory field on the Deployment record. Never add it to Events, snapshots, logs, or persisted storage.
  4. If deploy fails or is interrupted, clear/drop any candidate secret.
  5. On success, set the Deployment record's reveal status: available (secret held in memory), existing_parameter, permission_denied, or unavailable. Emit a non-secret success/warn event explaining why reveal is unavailable when relevant, with permission guidance for SSM failures.
- Add `DeploymentService.revealPassword(id)` implemented with atomic `Ref.modify` so concurrent calls cannot both receive the secret:
  - missing id → `ConnectorNotFound`;
  - no available slot/already revealed/not succeeded → typed unavailable/not-found;
  - available → take and clear the in-memory password, set status `already_revealed`, return `{ password }`.
- Keep secret out of `baseRecordView`/`snapshotOf`; do not include it in `DeploymentSummary`; prune/eviction drops the secret with the record.
- Add server tests with fake SSM: fresh parameter success stores and reveals once; second reveal/unavailable; existing parameter does not read or reveal; permission error still succeeds deployment with permission_denied; deploy failure drops candidate; concurrent reveal only succeeds once; snapshot/events/logs/summaries never contain password; connector restart behavior is naturally no in-memory slot.

### Web UI

- In the succeeded section of `apps/web/src/features/deployments/DeploymentProgressView.tsx` and related progress helpers/screen:
  - When `passwordReveal.available`, show an explicit "Reveal password once" button with warning copy that it is shown only once.
  - On click call `revealDeploymentPassword`, disable button while pending, then display password in a read-only/copyable field with a copy action and warning. Do not store in React state beyond the mounted view, sessionStorage/localStorage, URL, or logs. Clear local state on hide/dismiss/navigation/unmount as appropriate.
  - After successful reveal, mark locally revealed and never offer/autofocus it again; if the API reports already unavailable show a clear "Password was already revealed or is no longer available" message.
  - When reason is `existing_parameter`, show "Existing Secrets parameter retained; password is not revealed here."
  - When reason is `permission_denied`/`unavailable`, show reveal unavailable with guidance to check operator AWS permissions for `ssm:GetParameter` on the Secrets parameter and decrypt (default `aws/ssm` key); SSM/MOTD remain break-glass.
  - Merge new snapshot field in `deployment-progress.ts` without regressing event cursor behavior. Stop polling on terminal as today; refresh reads current reveal status (false after reveal).
- Web tests: pure helper tests for reveal status/merge/label and component-level state transitions if test harness exists; ensure no secret persisted in storage or URLs.

## Planned follow-up: frontend permission preflight

Mark as planned, not part of this implementation slice. Reference: `/tmp/opencode/handoff-remote-crew-permission-checks.md` (Kiro Crew Remote Crew account permission/eligibility checks).

When implemented:

- Add a read-only permission/eligibility check as an aside to the Deployment form flow (not a submit blocker).
- Probe reachability with the active connector identity/profile: STS identity already loaded, EC2 network-resolver read access, CloudFormation stack read access, and SSM read access relevant to the Secrets parameter; surface warnings with actionable guidance.
- Explicitly state that read-only reachability is not full permission verification (write/PassRole/decrypt cannot all be verified without writing); first deploy remains the real permission test and AccessDenied errors report missing actions.
- Keep warnings non-blocking like the reference; show exact missing action when deploy fails.

## Documentation and domain updates

- Update `README.md`, `docs/architecture.md`, and `docs/runbook.md`: stack waits for CreationPolicy signal up to 10 minutes; failure rolls back; Deployment `deploying` includes bootstrap wait; one-time reveal behavior, existing parameter rule, permission behavior, break-glass SSM/MOTD; planned form permission preflight.
- Record an ADR (next number) superseding ADR 0002's rejected WaitCondition/CreationPolicy decision, noting the 10-minute timeout and rollback tradeoff, plus the one-time reveal contract/at-most-once semantics.
- Update `GLOSSARY.md` with [Bootstrap readiness](#bootstrap-readiness) and [One-time password reveal](#one-time-password-reveal).

## Verification

- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm test` across workspace.
- Infra: synth stack tests for CreationPolicy/IAM/bootstrap signal; run shell syntax checks in tests.
- Server/contracts/client/web tests for reveal endpoint, one-time concurrency, SSM failure fallback, redaction/no-logging, snapshot state, UI behavior.
- Manual sandbox verification: deploy and confirm CloudFormation/Deployment wait until OpenCode/Caddy or Tailscale ready; break bootstrap to confirm failure/timeout and rollback; verify successful fresh deployment reveals password once, hide/reload no second reveal, existing parameter not revealed, missing SSM permission still deploys with guidance, and no secrets in events/snapshot/logs.
