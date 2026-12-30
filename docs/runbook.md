# Runbook

Use this runbook to deploy, inspect, back up, restore, update, replace, and destroy an OpenCodeBazook Deployment. Run commands on the instance through SSH or SSM Session Manager unless a step says otherwise. Replace placeholders such as `<deploymentId>` (a lowercase UUID such as `123e4567-e89b-12d3-a456-426614174000`), `<PublicIp>`, `<InstanceName>`, `<BucketName>`, `<region>`, and `<profile>` with your actual values. The default region is `eu-west-2`. Every manual `synth`, `diff`, `deploy`, `render:tailscale-setup`, `cdk import`, and `destroy` command requires `-c deploymentId=<deploymentId>`; the stack is `OpenCodeBazook-<deploymentId>` and derived resource names use that id, with no fixed-stack or legacy naming fallback.

## Repository and command layout

The repository root is a pnpm workspace orchestrator (`opencode-bazook`). Workspace-wide commands run from the root: `pnpm install`, `pnpm lint`, `pnpm lint:fix`, `pnpm format`, `pnpm format:check`, `pnpm typecheck`, and `pnpm test`. The CDK app lives in `packages/infra` (`@opencode-bazook/infra`), `apps/web` (`@opencode-bazook/web`) is a private package, `apps/server` (`@opencode-bazook/server`) is the Local connector CLI published with bin `opencode-bazook-connector`, `packages/contracts` (`@opencode-bazook/contracts`) holds private shared Effect Schema and HttpApi contracts, and `packages/client-runtime` (`@opencode-bazook/client-runtime`) holds the private browser-safe Effect Local connector runtime. Dependency direction: `packages/contracts` ← `packages/client-runtime` ← `apps/web`, and `packages/contracts` → `apps/server` (bundled into the published artifact). `apps/web` never imports `apps/server`, and `apps/server` never imports `apps/web` or `packages/client-runtime`; `packages/contracts/test/import-boundaries.test.ts` enforces the workspace boundaries.

Run CDK commands through the package filter: `pnpm --filter @opencode-bazook/infra run <script>` for `cdk`, `synth`, `diff`, `deploy`, `destroy`, `render:tailscale-setup`, and `typecheck`. CDK files such as `packages/infra/cdk.context.json` and `packages/infra/cdk.out` live under `packages/infra/`.

## Local connector CLI

Run the Local connector on the operator's computer with `opencode-bazook-connector [--port <n>] [--profile <name>] [--yes] [--open] [--help] [--version]`, or from the workspace with `pnpm --filter @opencode-bazook/server run dev`. It binds only to loopback `127.0.0.1`, prints the consent warning `This allows <web-origin> to access your AWS CLI and any authenticated contexts.` (orange on an interactive TTY, plain otherwise), and requires confirmation with `Do you accept?` (readline `Do you accept? [y/N] ` for non-interactive input) unless you pass `--yes`; the warning carries no `WARNING:` prefix or `--yes` hint, while `--help` documents `--yes`. `--port <n>` and `--port=<n>` select the loopback port as an integer from `1` to `65535`; precedence is the CLI flag, then `PORT`, then `48456`. After consent, profile precedence is `--profile <name>`/`--profile=<name>`, then an interactive TTY prompt `AWS profile (optional)` (blank keeps `AWS_PROFILE`/`AWS_DEFAULT_PROFILE` and the default credential chain; an explicit `default` selects that AWS profile), then the default credential chain; non-interactive runs never prompt, and `--yes` skips only consent (it still prompts for a profile on a TTY unless `--profile` is given). Startup verifies AWS authentication with `aws sts get-caller-identity`; on an interactive TTY a `Checking AWS authentication...` spinner accompanies the check, and when unauthenticated an orange warning `Not logged in to AWS. Starting CLI login...` precedes `aws login` or, for an IAM Identity Center profile detected in AWS config, `aws sso login --profile <name>`, with child output on stderr, one re-check, and `Authenticated as: <arn>` on success. Non-interactive terminals skip login and fail with guidance, an explicit profile missing from AWS config/credentials fails fast, and missing or unsupported AWS CLI login support fails with upgrade guidance; failures keep the existing error path. Prompts and login output go to stderr; auth failure exits non-zero before token generation, server start, or handoff with no stdout output. The listener binds before startup writes the handoff. On an interactive TTY, startup renders a stderr clack box titled `Click to connect` with `Open: <handoff URL>` and `Or paste token manually: <token>`, then `➜ Listening on: http://127.0.0.1:<port>/` and `● Waiting for connection... (Press Ctrl+C to stop)`, and writes no raw stdout handoff; non-interactive runs print only the two-line `Connect URL:`/`Manual token:` handoff to stdout with no ANSI styling and no token on stderr. The handoff URL is `<web-origin>/connect#token=<token>&port=<port>` using the selected port; `--open` opens the bare hosted frontend origin without the token. The token appears on stderr only in the interactive TTY box when stderr is a TTY and never in structured logs, errors, or argv. Bind failures report the error to stderr and exit non-zero without printing a handoff or opening the browser. The cached active identity is exposed at authenticated `GET /aws/identity` as `{ profile, account, arn, defaultRegion }` (`profile` is `null` for the default chain; `defaultRegion` is `CDK_DEFAULT_REGION`, then `AWS_REGION`, then `eu-west-2`), while `GET /health` remains unauthenticated. `--help` prints usage and `--version` prints the package version; both exit 0 before config validation or consent. Unknown arguments and invalid or missing `--port` or `--profile` values print usage to stderr and exit with status 2. From the repository root, `pnpm test:bin:artifact` builds, packs, and scans the artifact without network access; `pnpm test:bin` also installs the tarball and exercises the published bin.

| Variable                | Default                                                   | Purpose                                                                                                                                                                                                             |
| ----------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CONNECTOR_WEB_ORIGIN`  | `http://localhost:3000`                                   | Hosted frontend origin used for the handoff URL, Origin allowlist, and CORS. Must be an exact absolute `http(s)` origin with no path, query, fragment, credentials, or wildcard.                                    |
| `CONNECTOR_DEV_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` when unset* | Comma-separated exact local development origins allowed in addition to `CONNECTOR_WEB_ORIGIN`. Set an empty value to disable dev origins; blank entries and wildcards are rejected. Same setting feeds the web CSP. |
| `PORT`                  | `48456`                                                   | Loopback connector port, an integer from `1` to `65535`.                                                                                                                                                            |
| `--port <n>`            | none (uses `PORT`, then `48456`)                          | CLI loopback connector port, an integer from `1` to `65535`. Accepts `--port <n>` or `--port=<n>` and takes precedence over `PORT`.                                                                                 |
| `--profile <name>`      | interactive prompt, then default credential chain         | AWS profile for startup auth and connector AWS access. Accepts `--profile <name>` or `--profile=<name>`; blank keeps `AWS_PROFILE`/`AWS_DEFAULT_PROFILE`; an explicit name such as `default` selects that profile.  |

\* The default dev origins apply only when `CONNECTOR_WEB_ORIGIN` is unset (local development). When `CONNECTOR_WEB_ORIGIN` is configured, only that hosted origin is allowlisted unless `CONNECTOR_DEV_ORIGINS` explicitly adds dev origins. The web app reads `CONNECTOR_DEV_ORIGINS` for its CSP `connect-src` dev origins as well. These are exact configurable origins, not arbitrary localhost ports. Invalid `CONNECTOR_WEB_ORIGIN`, `CONNECTOR_DEV_ORIGINS`, or `PORT` values fail startup with a `ConfigError` instead of falling back.

### Connect gate and token handoff

The hosted app renders the Connect gate at `/` when no Connector session exists and the authenticated Deployment list when connected. The gate shows connector status, retry attempts, a setup command with a package-manager selector and copy action, manual token and port override inputs, `/health` detection, and browser help. Package-manager commands for `@opencode-bazook/server` are:

| Manager | Command                            |
| ------- | ---------------------------------- |
| npm     | `npx @opencode-bazook/server`      |
| pnpm    | `pnpm dlx @opencode-bazook/server` |
| yarn    | `yarn dlx @opencode-bazook/server` |
| bun     | `bunx @opencode-bazook/server`     |
| nub     | `nubx @opencode-bazook/server`     |
| vp      | `vp dlx @opencode-bazook/server`   |

A non-default port appends `--port <port>` to the shown command. The `/connect#token=<token>&port=<port>` route consumes, validates, and strips the fragment, then replaces the route with `/`. Authenticated routes `/new` (Deployment form) and `/deployments/$id` (Deployment details) use the `RequireConnectorSession` guard and redirect to `/` without a Connector session.

Manual token entry validates through the protected connector `describe` endpoint and saves credentials only after success, in memory plus per-tab `sessionStorage`; no `localStorage` or cookies are used, and the raw token is not logged or kept in state. When no usable session is known, including disconnected and rejected-token (401/403) states, the app polls unauthenticated `GET /health` about every two seconds to distinguish connector detected from not running; a token is still required. Stored or manual credentials in retryable states (unreachable, connection loss, protocol error) auto-retry about every two seconds with an attempt count and a Retry now action, stopping on connected, invalid token, forbidden, or disconnected. A single controller mounted at the app root owns initialization, retry attempts, and retry/health scheduling so navigation and multiple consumers cannot duplicate or reset retries; each poll waits for the previous request, and in-flight probes abort on port, state, or mount changes. Losing the connector while in the app returns to the Connect gate. While connected, the app quietly revalidates the session about every five seconds and on focus or tab visibility, so losing the connector while in the app enters connection-lost and returns to the Connect gate automatically. The app shell header shows connector session details, Check connection, and Disconnect; its content is the Deployment list, form, or details screen.

### Connector HTTP security boundary

The Local connector's global security middleware runs before routing and bearer auth, with redacted error-response logging outermost. It accepts only loopback Host values derived from the bound port (`127.0.0.1:<port>` and `localhost:<port>`); a missing or mismatched Host returns 403 `ConnectorForbidden` with reason `host_not_allowed`. Any present Origin must exactly match `CONNECTOR_WEB_ORIGIN` or an explicit `CONNECTOR_DEV_ORIGINS` origin, otherwise it returns 403 with reason `origin_not_allowed`; valid-bearer requests with no Origin remain allowed for CLI and automation. Allowed origins receive non-credentialed CORS with `Vary: Origin` for `GET`, `POST`, `DELETE`, and `OPTIONS` with `Authorization` and `Content-Type` headers, and `Access-Control-Allow-Private-Network: true` only for allowed-origin PNA requests.

Malformed raw request targets are rejected before routing with 400 `ConnectorInvalidRequest` (`kind: "malformed_target"`). The raw target must start with one `/` and not `//`, must not contain `#`, `\`, or `;`, and the raw path before `?` must have no empty `//` segment, no `.` or `..` segment, no forbidden or control characters, and no invalid percent-encoding after up to three percent-decoding passes. Host and Origin checks run before raw-target validation.

Browser navigation requests with `Sec-Fetch-Mode: navigate` and `Sec-Fetch-Site: cross-site` or `same-site` are rejected with 403 `ConnectorForbidden` (`reason: "request_site_not_allowed"`), even with a valid bearer token or allowed Origin. Allowed-origin CORS fetches and preflights and non-browser clients that send no fetch metadata remain allowed, subject to Host, Origin, raw-target, and bearer checks. These rules apply to the mutating Deployment endpoints and are covered by raw-socket and security tests. See [Architecture](architecture.md#local-connector-http-security-boundary).

### Deployment list, details, and deletion

After connecting, `/` is the Deployment list: recent Deployments newest first with a user-facing progress label derived from `status` and `phase`, stack and Deployment ids, creation time, and deletion state. Raw `status` and `phase` remain Connector API fields; the primary UI does not show raw phase names. `New deployment` opens the form at `/new`; selecting a row opens details at `/deployments/$id`, which shows the same derived progress label, live events, outputs or failure with friendly failure context, one-time password reveal state, and deletion state, with Back to list and New deployment actions.

The list row menu and details page expose Delete only for a terminal Deployment (`succeeded` or `failed`) whose deletion state is `none` or `failed`. Both require typing `confirm` in a confirmation dialog and warn that retained resources remain: the backup bucket and its backups, EBS snapshots, and the Secrets parameter. Starting deletion from details refreshes the list and returns to `/`; a direct or reloaded details page while deletion runs keeps polling and shows deletion state, timestamps, and any failure.

Deletion is asynchronous and uses the Deployment target region and AWS profile stored internally when the Deployment was created (never exposed in snapshots, summaries, events, logs, or persisted state). The list immediately shows the Deleting state with a spinner and refreshes about every second while any deletion is active; a completed deletion removes the row, and a failed deletion keeps the row with its sanitized error and allows retry from the row menu or details page. The API equivalent is authenticated `DELETE /deployments/:id`, which returns 202 with a snapshot in `deleting` state. Deletion is allowed only for terminal Deployments and only when no other Deployment or deletion is active; conflicts return typed 409 (`deployment_not_deletable`, `deletion_in_progress`, `already_deleted`, or `active_operation`). While a deletion runs, new `POST /deployments` requests return 409 `active_operation` and other deletions return 409 until it settles. Deletion calls CloudFormation `DeleteStack` on the Deployment's own `OpenCodeBazook-<deploymentId>` stack without a retain-resources list and polls until the stack is gone or `DELETE_COMPLETE`; a missing stack succeeds, while a CloudFormation failure, `DELETE_FAILED`, or poll timeout records deletion state `failed` and can be retried. A deleted Deployment leaves `GET /deployments` but remains readable by id as a `deleted` tombstone until history eviction or connector restart.

### Deployment bootstrap

Each Local connector Deployment checks whether the `CDKToolkit` CloudFormation stack exists in the target account and region before synthesis. If the stack exists, bootstrapping is skipped and the Deployment proceeds directly to synthesizing and deploying. If it is missing, the Deployment enters the `bootstrapping` phase, runs Toolkit bootstrap for `aws://<account>/<region>` with the selected profile and credentials, then continues synthesizing and deploying the Deployment's generated `OpenCodeBazook-<deploymentId>` stack in the same Deployment; no second job is created. Toolkit bootstrap notifications appear as Deployment events.

If the bootstrap check fails due to access or configuration errors, or Toolkit bootstrap fails, the Deployment is marked `failed` in the `bootstrapping` phase with the error and no synthesis or deploy is attempted. Required operator permissions are CloudFormation `DescribeStacks` on `CDKToolkit` for the check, and when bootstrapping a fresh environment the standard CDK bootstrap permissions to create or update the bootstrap stack and its resources (CloudFormation stack and change-set operations, IAM roles and policies, S3 bucket and object access, ECR repository, and SSM parameter), in addition to the synthesis and deployment permissions listed below. Direct CDK CLI deploys still require a manual `cdk bootstrap`.

After synthesis the Deployment enters `deploying` and waits for CloudFormation stack creation. The Instance has a CloudFormation `CreationPolicy` `ResourceSignal` with count `1` and timeout `PT10M`, so stack creation does not complete until the Instance signals bootstrap readiness: full first-boot completion with packages and tools installed, secrets fetched, OpenCode healthy on loopback, Caddy active or Tailscale Serve/Funnel applied, and cron enabled. External reachability of `OpenCodeUrl` is not required. Both bootstrap scripts install an `EXIT` trap that signals `SUCCESS` only after full completion and `FAILURE` on non-zero exit; the user-data stub also signals `FAILURE` best-effort for asset download or checksum failures once AWS CLI is available, while earlier failures rely on the 10-minute timeout. CloudFormation `SignalResource` carries only `SUCCESS` or `FAILURE`, not a custom failure reason. Failure or timeout triggers CloudFormation rollback (rollback remains enabled), deletes the failed Instance, and ends the Deployment `failed` in `deploying`; detailed logs on the deleted Instance are lost. No new Deployment phase is added: `deploying` includes the bootstrap wait and `finalizing` retrieves outputs only after stack completion. `POST /deployments` does not accept `deploymentId` or `stackId`; the connector generates the lowercase-UUID Deployment id and reports the derived `OpenCodeBazook-<deploymentId>` stack name as `stackId` on snapshots and summaries.

### Failed stacks, legacy stacks, and connector history

A failed create or rollback leaves a failed CloudFormation stack shell named `OpenCodeBazook-<deploymentId>` for diagnostics; inspect it with `aws cloudformation describe-stacks --stack-name OpenCodeBazook-<deploymentId> --region <region>` and `describe-stack-events`. Because each Deployment has a unique stack name, that failed shell no longer blocks the next Deployment. After collecting diagnostics, delete it from the Deployment list or details page (or `DELETE /deployments/:id`) as a failed Deployment, or clean it up manually (`aws cloudformation delete-stack --stack-name OpenCodeBazook-<deploymentId> --region <region>`, or the manual `destroy` command with the same `deploymentId`). Generated resources such as the retained S3 bucket, SSM SecureString parameters, snapshots, and Tailscale devices may survive outside the stack lifecycle and need separate cleanup.

Existing manually deployed legacy `OpenCodeBazook` stacks are left untouched by the connector and by per-Deployment commands; do not delete or overwrite one as part of another Deployment's cleanup. Connector Deployment history is in memory per process: `GET /deployments` returns recent summaries newest first, `GET /deployments/:id` returns the snapshot including deletion state and events, the connector retains the last 20 finished Deployments, evicts the oldest finished records first, and never evicts the active Deployment or a Deployment being deleted. Deleted Deployments leave the list but remain readable by id until evicted; Deployments are not persisted or recovered after connector restart. One Deployment or Deployment deletion is active per connector at a time. Cancellation of an in-flight Deployment, persistent history/restart discovery, SSE event streaming, and parallel Deployments remain follow-up work.

### One-time password reveal

After a successful Deployment, the Local connector can reveal a newly generated OpenCode password once. Before deploying, it performs a best-effort `ssm:GetParameter` existence check on the Secrets parameter (without decryption). If the parameter already exists before deploy, the succeeded snapshot records `existing_parameter` and no reveal is offered. If the check fails for access or another error, the snapshot records `permission_denied` or `unavailable`, and the Deployment still runs and can succeed. Only when the parameter was absent before deploy does the connector read it with decryption after success, parse the `OPENCODE_PASSWORD=` line, and hold the password only in connector memory. The success snapshot includes non-secret `passwordReveal` state (`available: true` or `available: false` with reason `not_succeeded`, `existing_parameter`, `permission_denied`, `unavailable`, or `already_revealed`), and the succeeded Deployment screen shows an explicit `Reveal password once` button only when available. Clicking consumes the slot atomically through `POST /deployments/:id/password/reveal` (`Cache-Control: no-store`), displays the password in a read-only field with a copy action and warning, and clears the local value when hidden or unmounted. Reloading before clicking still offers reveal because the slot is in connector memory; after reveal, refresh or navigation never offers it again, and connector restart forgets an unrevealed slot. No password is persisted by the connector or placed in snapshots, summaries, events, logs, URLs, browser storage, or Deployment events. Missing `ssm:GetParameter` or decrypt permission does not fail the Deployment; the UI shows guidance to check `ssm:GetParameter` on the Secrets parameter and decrypt with the default `aws/ssm` key. The Secrets parameter, SSM Session Manager, SSH, and MOTD remain break-glass sources.

### Planned deployment form permission preflight (not implemented)

A read-only account permission/eligibility preflight is planned future work, not implemented in this slice. Following the read-only reachability model of KiroCrew Remote Crew account permission/eligibility checks, it would appear as an aside in the Deployment form flow and probe read-only reachability with the active connector identity/profile: the already-loaded STS identity, EC2 network-resolver read access, CloudFormation stack read access, and SSM read access relevant to the Secrets parameter. Each probe would surface a non-blocking warning with actionable guidance rather than blocking submit. Read-only reachability is explicitly not full permission verification because write, PassRole, and decrypt permissions cannot all be verified without writing; the first Deployment remains the real permission test and reports the exact missing action on `AccessDenied`. See [ADR 0005](adr/0005-bootstrap-readiness-and-one-time-password-reveal.md).

### Manual sandbox verification

Real AWS provisioning is verified manually in a disposable sandbox AWS account and is deliberately excluded from the default `pnpm test` suite and CI. Use an explicit sandbox `--profile <sandbox-profile>` and inspect Deployment events and outputs after each scenario.

1. **Fresh/unbootstrapped account or region.** Choose a sandbox account and region with no `CDKToolkit` stack (`aws cloudformation describe-stacks --stack-name CDKToolkit --region <region>` should report that the stack does not exist). Start the Local connector with the sandbox profile, create a Deployment through authenticated `POST /deployments`, and poll `GET /deployments/:id` until it reaches `succeeded`. Verify the phases include `bootstrapping`, then `synthesizing`, `deploying`, and `finalizing`; `deploying` stays active until bootstrap finishes; a `CDKToolkit` stack now exists; the success snapshot exposes `PublicIp`, `BucketName`, `Hostname`, `InstanceName`, `OpenCodeUrl`, and `passwordReveal: { available: true }` for a newly generated password; and events contain no credentials, login output, or secret values. Confirm a concurrent `POST /deployments` returns 409 and `GET /deployments` lists the summary newest first without events, outputs, or password reveal state.
2. **Already bootstrapped account or region.** Repeat the same Deployment where `CDKToolkit` already exists. Verify the `bootstrapping` phase is skipped and phases move from `synthesizing` through `deploying` and `finalizing` to `succeeded` with the five outputs.
3. **Failure paths.** Verify a profile without CloudFormation `DescribeStacks` permission fails in the `bootstrapping` phase with a clear error and no synthesis/deploy attempt; a bootstrap failure also fails in `bootstrapping`; a synth or deploy failure ends `failed` in the last phase reached; and an output retrieval failure ends `failed` in `finalizing` with a message that the stack may have deployed but outputs are unavailable. Verify a failing or timed-out bootstrap (for example a missing Tailscale auth key on a Tailscale deployment) signals `FAILURE` or reaches the 10-minute timeout, rolls back and deletes the failed Instance, and ends the Deployment `failed` in `deploying` with CloudFormation failure/timeout details; the failed stack shell `OpenCodeBazook-<deploymentId>` remains for diagnostics and manual cleanup and does not block retrying with a new Deployment id. Clean up sandbox resources afterwards (failed stack shell via manual `delete-stack` or `destroy` with the same `deploymentId`, any other per-Deployment stacks, retained S3 buckets and SSM parameters if created, and any Tailscale device).
4. **One-time password reveal paths.** On a fresh deployment with a newly generated password, verify the succeeded screen offers `Reveal password once`; reloading before clicking still allows reveal; clicking returns the password once with `Cache-Control: no-store`, shows the copy action, and hiding or navigating away removes it from the page. Verify refresh or navigation after clicking shows already revealed, a Deployment against a pre-existing Secrets parameter shows `existing_parameter` guidance with no reveal, and a connector lacking `ssm:GetParameter`/decrypt permission still deploys successfully with `permission_denied` guidance. Verify snapshots, summaries, events, logs, URLs, and browser storage never contain the password, and restarting the connector before reveal discards an unrevealed slot.

## Before you deploy

- Use Node.js 24 and pnpm 11.
- Install AWS CLI v2 with credentials/profile access to the target account.
- Set `CDK_DEFAULT_ACCOUNT` to the target account ID. `CDK_DEFAULT_REGION` is optional and defaults to `eu-west-2`.
- Bootstrap CDK in that account and region for direct CDK CLI commands: `pnpm --filter @opencode-bazook/infra run cdk bootstrap aws://$CDK_DEFAULT_ACCOUNT/${CDK_DEFAULT_REGION:-eu-west-2}`. The Local connector checks for the `CDKToolkit` stack and auto-bootstraps a fresh account or region before deploying, so connector Deployments do not require a prior manual bootstrap.
- Have an existing VPC and subnet that satisfy [existing network requirements](#existing-network-requirements). Caddy exposure requires an internet-gateway subnet; Tailscale exposure accepts internet-gateway or NAT-gateway egress. The stack creates no VPC resources.
- Synthesize/deploy with credentials that can run the EC2 network resolver describes (`ec2:DescribeVpcs`, `ec2:DescribeSubnets`, `ec2:DescribeRouteTables`, `ec2:DescribeInstanceTypeOfferings`, and `ec2:DescribeNatGateways`) and read the Canonical Ubuntu AMI SSM parameter when it is not cached. The resolver runs in the synthesis process.
- For the default `exposure=caddy` mode, prepare a DNS zone for `hostname`. Use any provider in manual mode or a Route 53 hosted zone ID for `dnsMode=route53`.
- For `exposure=tailscale`, prepare the tailnet, enable MagicDNS and HTTPS Certificates, define `tag:opencode-bazook`, grant tailnet access to the chosen HTTPS port, and decide whether Funnel is allowed. Create a tagged auth key and store it in an operator-managed Parameter Store SecureString before deployment. See [Tailscale exposure](#tailscale-exposure).
- A fresh deployment creates the private retained S3 backup bucket in the `OpenCodeBazook-<deploymentId>` stack and a Secrets parameter at `/opencode-bazook/<deploymentId>/secrets.env`. If an S3 bucket with the configured name already exists from an earlier deployment of the same Deployment id, import it into `OpenCodeBazook-<deploymentId>` first. See [Existing backup bucket and import](#existing-backup-bucket-and-import).
- The stack creates an ED25519 SSH key pair named `opencode-bazook-<deploymentId>-key`. Its private key is generated by EC2 and stored in the SSM SecureString parameter `/ec2/keypair/<key-pair-id>`; no pre-existing SSH key is needed. Retrieve it after deployment with [SSH access](#ssh-access).
- Hostnames, Route 53 record names, and Tailscale hostnames must be unique per Deployment. Uniqueness is operator-owned: there is no cross-stack validation and no Route 53 retain behavior on destroy.
- Existing manually deployed legacy `OpenCodeBazook` stacks are untouched. Manual CDK commands require `-c deploymentId=<deploymentId>`; a failed rollback stack remains for diagnostics and manual cleanup but does not block the next Deployment.
- For SSM Session Manager access, install the AWS Session Manager plugin locally if you want interactive sessions. The instance role includes `AmazonSSMManagedInstanceCore`, and the user-data stub ensures the SSM agent is enabled early.
- For one-time password reveal through the Local connector, operator credentials need `ssm:GetParameter` on the Secrets parameter in the target account and region (the pre-deploy existence check reads without decryption; the post-success read uses decryption with the default `aws/ssm` key). Without it, the Deployment still succeeds but reveal is unavailable with permission guidance; the Secrets parameter, SSH/SSM, and MOTD remain break-glass sources.

### Existing network requirements

The stack resolves one existing IPv4 subnet with internet-gateway (IGW) or NAT-gateway egress at synthesis time via the AWS SDK EC2 client. It creates no VPC, subnet, internet gateway, NAT gateway, route table, or IPv6 resources.

Selection order:

1. Explicit `subnetId` context, if set. An explicit pin uses the same route, Availability Zone, Block Public Access, and exposure-compatibility checks as discovery.
2. The region's default VPC, if one exists.
3. The region's only VPC, if exactly one VPC exists.
4. Otherwise synthesis fails: zero VPCs, multiple VPCs with no default and no `subnetId`, or no usable subnet in the VPC.

Within the selected VPC, usable IGW candidates are preferred over NAT candidates in both default-VPC and only-VPC discovery. Candidates within an egress kind are sorted by subnet ID for a deterministic tie-break. `exposure=caddy` accepts IGW only and rejects NAT candidates; `exposure=tailscale` accepts either IGW or NAT. Pinning a NAT subnet with `exposure=caddy` is rejected; pinning an IGW or NAT subnet with `exposure=tailscale` is accepted only when every check passes.

A selected subnet must satisfy all of these checks, or synthesis fails with a specific error:

- The subnet exists, has `SubnetId` and `VpcId`, and is in the resolved VPC. `subnetId` must match `^subnet-[0-9a-f]{8,17}$`.
- The subnet state is `available` when reported, and it has an Availability Zone.
- Its effective route table is the explicitly associated table, else the VPC main route table, else the single route table. An explicitly associated table with no egress does not fall back to the main table. It must contain an IPv4 default route `0.0.0.0/0` targeting an internet gateway (`igw-...`) or NAT gateway (`nat-...`) whose route `State` is `active`. Missing or non-active state (including blackhole) is rejected with the offending target and state named. Transit-gateway, instance, network-interface, VPC-peering, egress-only internet-gateway, carrier/local gateway, missing-target, and other targets are rejected.
- The subnet's Availability Zone offers the configured `instanceType` (default `t3.medium`) according to `DescribeInstanceTypeOfferings`.
- Effective per-subnet VPC Block Public Access state allows egress, read from `Subnet.BlockPublicAccessStates.InternetGatewayBlockMode`. IGW candidates fail in `block-ingress` or `block-bidirectional` mode; `off`, missing state, or another non-blocking state is allowed. NAT candidates resolve the route's NAT gateway with `DescribeNatGateways`, read the gateway subnet (fetching a missing subnet row with `DescribeSubnets`), and fail only when that gateway subnet is `block-bidirectional`; `block-ingress`, `off`, and missing state are allowed. Any failure to resolve the NAT gateway subnet's BPA state is treated as not cut off: a `DescribeNatGateways` error (including denied `ec2:DescribeNatGateways` on a shared VPC), no matching NAT gateway, a `DescribeSubnets` error for the gateway subnet, or no matching gateway-subnet row all allow the NAT candidate with unknown BPA state. The resolver does not call or require the global `DescribeVpcBlockPublicAccessOptions` or `DescribeVpcBlockPublicAccessExclusions` APIs. Explicit `subnetId` pins apply the same BPA and NAT cut-off checks.

Useful inspection commands:

```bash
aws ec2 describe-vpcs --region <region> \
  --query 'Vpcs[].[VpcId,IsDefault,CidrBlock]' --output table
aws ec2 describe-subnets --filters Name=vpc-id,Values=<VpcId> --region <region> \
  --query 'Subnets[].[SubnetId,AvailabilityZone,MapPublicIpOnLaunch,State,BlockPublicAccessStates.InternetGatewayBlockMode]' --output table
aws ec2 describe-route-tables --filters Name=vpc-id,Values=<VpcId> --region <region> \
  --query 'RouteTables[].[RouteTableId,Associations[].SubnetId,Routes[].{Dest:DestinationCidrBlock,Igw:GatewayId,Nat:NatGatewayId,State:State}]' --output table
aws ec2 describe-nat-gateways --region <region> \
  --query 'NatGateways[].[NatGatewayId,SubnetId,State]' --output table
aws ec2 describe-instance-type-offerings --location-type availability-zone \
  --filters Name=location,Values=<AvailabilityZone> Name=instance-type,Values=<InstanceType> \
  --region <region> --query 'InstanceTypeOfferings[].[Location,InstanceType]' --output table
```

The resolver does not create or repair networking. Fix the subnet, route, availability zone, exposure compatibility, or Block Public Access state in the account, or supply a different `-c subnetId=...`. IPv6 is not used anywhere in the stack.

## Configure and deploy

### Configuration reference

`deploymentId` is required; every other setting has a default. Override any key with `-c key=value`. Only the keys below are read; unknown context keys are ignored. Removed legacy keys such as `bundleId`, `blueprintId`, and `availabilityZone` are not read.

| Key                             | Default                                              | Purpose                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deploymentId`                  | required                                             | Lowercase UUID (`8-4-4-4-12` hex). Required on every deployment path, including manual CDK CLI commands. Derives stack `OpenCodeBazook-<deploymentId>`, bucket `opencode-bazook-<deploymentId>`, Secrets parameter `/opencode-bazook/<deploymentId>/secrets.env`, Tailscale auth parameter `/opencode-bazook/<deploymentId>/tailscale-auth-key`, and key pair `opencode-bazook-<deploymentId>-key`. |
| `hostname`                      | `opencode.example.com`                               | Public FQDN without a scheme for Caddy mode. Validated and ignored for Tailscale.                                                                                                                                                                                                                                                                                                                   |
| `instanceName`                  | `opencode-bazook`                                    | Display name/tag only; may repeat across Deployments. Used for `Name` tags, security group/EIP/role names, and descriptions. It does not derive the key pair or parameter paths.                                                                                                                                                                                                                    |
| `instanceType`                  | `t3.medium`                                          | EC2 instance type. Must be offered in the resolved subnet's Availability Zone.                                                                                                                                                                                                                                                                                                                      |
| `subnetId`                      | none                                                 | Optional existing subnet ID (IGW or NAT, subject to exposure compatibility). Overrides default/only-VPC discovery and uses the same route, AZ, BPA, and exposure checks.                                                                                                                                                                                                                            |
| `opencodeVersion`               | `2.6.4`                                              | Pinned OpenCode version installed at first boot.                                                                                                                                                                                                                                                                                                                                                    |
| `dnsMode`                       | `manual`                                             | `manual` creates no DNS resources. `route53` creates an A record in Caddy mode only.                                                                                                                                                                                                                                                                                                                |
| `tlsMode`                       | `auto`                                               | `auto` enables Caddy automatic HTTPS for `hostname`. `http` serves plain HTTP on port 80. Caddy only; rejected with Tailscale.                                                                                                                                                                                                                                                                      |
| `hostedZoneId`                  | none                                                 | Required when `dnsMode=route53` in Caddy mode only. Existing Route 53 hosted zone ID.                                                                                                                                                                                                                                                                                                               |
| `recordName`                    | `<hostname>`                                         | Optional Route 53 record FQDN. Used only when `dnsMode=route53` and `exposure=caddy`.                                                                                                                                                                                                                                                                                                               |
| `bucketName`                    | `opencode-bazook-<deploymentId>`                     | Private retained S3 backup bucket in `OpenCodeBazook-<deploymentId>`. Independent of `instanceName`; an explicit override is operator responsibility.                                                                                                                                                                                                                                               |
| `backupRetentionDays`           | `30`                                                 | Days to keep local/S3 backups and DLM EBS snapshots. Integer 1 to 3650.                                                                                                                                                                                                                                                                                                                             |
| `exposure`                      | `caddy`                                              | `caddy` uses public Caddy by default. `tailscale` uses Tailscale Serve or Funnel.                                                                                                                                                                                                                                                                                                                   |
| `tailscaleHostname`             | none                                                 | Required when `exposure=tailscale`. MagicDNS FQDN `<device>.<tailnet>.ts.net`.                                                                                                                                                                                                                                                                                                                      |
| `tailscaleAccess`               | `serve`                                              | `serve` uses tailnet HTTPS. `funnel` uses public HTTPS. `funnel` is rejected when `exposure=caddy`.                                                                                                                                                                                                                                                                                                 |
| `tailscaleHttpsPort`            | `443`                                                | `443`, `8443`, or `10000` for Tailscale Serve or Funnel. Ignored for `caddy`.                                                                                                                                                                                                                                                                                                                       |
| `tailscaleAuthKeyParameterName` | `/opencode-bazook/<deploymentId>/tailscale-auth-key` | Optional Parameter Store parameter name/path override for the Tailscale auth key SecureString. Public name only, never the secret value. Ignored for `caddy`.                                                                                                                                                                                                                                       |

`instanceType` defaults to `t3.medium`. The type pattern accepts values like `t3.medium` or `m7g.large`, and the resolved Availability Zone must offer it.

Additional validation rules:

- `tailscaleHostname` is required when `exposure=tailscale`. It must be lowercase `<single-device-label>.<single-tailnet-label>.ts.net`, matching the tailnet MagicDNS suffix, without scheme or trailing dot. It is validated but ignored when `exposure=caddy`.
- `exposure=tailscale` requires `dnsMode=manual` (the default) and rejects `tlsMode=http`. `tlsMode=auto` is accepted but unused because Caddy is not installed. `exposure=caddy` rejects `tailscaleAccess=funnel`; other valid Tailscale fields are accepted and ignored. Malformed Tailscale values are rejected in every mode.
- `tailscaleAccess` is `serve` or `funnel`. `tailscaleHttpsPort` accepts only `443`, `8443`, or `10000`, as an integer or all-digit string.
- `tailscaleAuthKeyParameterName` must be a valid Parameter Store name/path of letters, digits, `.`, `_`, `-`, and `/`, at most 1011 characters, with no empty, `.`, or `..` segments. Invalid overrides fail validation.
- Never put a Tailscale auth key or any secret value in CDK context. Only the keys listed above are read. The Tailscale auth key SecureString and Secrets parameter are read by the instance at runtime using the instance role; the stack template, user data, and bootstrap asset contain no secret values.
- Derived names use `deploymentId`: stack `OpenCodeBazook-<deploymentId>`, default bucket `opencode-bazook-<deploymentId>`, Secrets parameter `/opencode-bazook/<deploymentId>/secrets.env` (no override), default Tailscale auth parameter `/opencode-bazook/<deploymentId>/tailscale-auth-key`, and key pair `opencode-bazook-<deploymentId>-key` (no override). The default bucket does not change when `instanceName` changes, and `bucketName` is validated when derived. Changes to the default bucket or parameter names are persisted in AWS, so changing `deploymentId` creates a new independent stack with fresh resources rather than renaming old ones.
- Hostnames, Route 53 record names, and Tailscale hostnames must be unique per Deployment. This slice enforces no cross-stack uniqueness and retains no DNS records on destroy; explicit overrides remain operator responsibility.

The deploy prints five outputs in every mode: `PublicIp`, `BucketName`, `Hostname`, `InstanceName`, and `OpenCodeUrl`.

- In default Caddy mode, placement is always an internet-gateway subnet with an Elastic IP. `Hostname` is `hostname` and `OpenCodeUrl` is `https://<hostname>`. Caddy serves that URL once DNS points the hostname at `PublicIp` (the Elastic IP). With `-c tlsMode=http`, Caddy serves plain HTTP on port 80 and the stack outputs `OpenCodeUrl = http://<PublicIp>`.
- In Tailscale mode, `Hostname` is `tailscaleHostname` and `OpenCodeUrl` is `https://<tailscaleHostname>`. When the port is not 443, it is `https://<tailscaleHostname>:<tailscaleHttpsPort>`. These outputs describe the intended endpoint and become live after first-boot `tailscale-setup.sh apply` succeeds on the instance. The Tailscale URL does not use `PublicIp`.
- `PublicIp` is the associated Elastic IP and SSH/manual-DNS target on internet-gateway placement. On NAT-gateway placement, no Elastic IP or public IPv4 address is created and `PublicIp` is the empty string `""`; all five outputs are still emitted. Direct internet SSH is unavailable on NAT placement even though TCP 22 remains open, so use SSM Session Manager.

### Resource tags and version tag

Every taggable Deployment stack resource receives the canonical tags applied at stack scope: `project=opencode-bazook`, `managed-by=cdk`, `deployment=<deploymentId>`, and `opencode-bazook-version=<infra package version>`. The version tag key derives from the project constant and its value from the `@opencode-bazook/infra` package manifest (`packages/infra/package.json`), so a synthesized stack records the infra version that produced it. The Instance tags propagate to its root EBS volume; the DLM lifecycle policy and its target tags use the same canonical tags (including the version tag), so each Deployment's policy snapshots only its own volume, and the DLM service role carries them too.

Known untaggable exceptions are explicit: the Elastic IP association (`AWS::EC2::EIPAssociation`, CloudFormation has no tags property), the optional Route 53 record (`AWS::Route53::RecordSet`, record sets do not support tags), and the CDK bootstrap asset object (uploaded to the CDK bootstrap bucket; the stack references its S3 location and creates no taggable resource for it). The EIP itself, key pair, security group, instance profile role, backup bucket, DLM policy, and other taggable resources carry the canonical tags.

Inspect tags on stack resources with `aws cloudformation describe-stack-resources --stack-name OpenCodeBazook-<deploymentId> --region <region>` and the resource-specific describe command (for example `aws ec2 describe-instances --filters "Name=tag:deployment,Values=<deploymentId>"`); the DLM policy target tags must match the root volume tags. Existing manually created snapshots should carry `<infra-package-version>` as `opencode-bazook-version` when following the canonical tag set.

### Deploy examples

The CDK CLI populates `CDK_DEFAULT_ACCOUNT` and `CDK_DEFAULT_REGION` from the active profile, or use shell environment variables. Synthesis requires live AWS credentials because the existing-network resolver runs at synth time.

Run checks and deploy with defaults:

```bash
pnpm install
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm --filter @opencode-bazook/infra run synth --profile <profile> -c deploymentId=<deploymentId>
pnpm --filter @opencode-bazook/infra run diff --profile <profile> -c deploymentId=<deploymentId>
pnpm --filter @opencode-bazook/infra run deploy --profile <profile> -c deploymentId=<deploymentId>
```

`pnpm --filter @opencode-bazook/infra run synth` and `pnpm --filter @opencode-bazook/infra run diff` also perform the network resolver lookup and may fetch the Canonical AMI context value on first use. Deploy automatically synthesizes with the same config.

Deploy with a hostname override, explicit subnet/type, and optional instance name:

```bash
pnpm --filter @opencode-bazook/infra run deploy --profile <profile> \
  -c deploymentId=<deploymentId> \
  -c hostname=<your-domain> \
  -c subnetId=subnet-0123456789abcdef0 \
  -c instanceType=t3.medium \
  -c instanceName=opencode-bazook
```

Deploy without a domain over plain HTTP for temporary testing or trusted networks:

```bash
pnpm --filter @opencode-bazook/infra run deploy --profile <profile> \
  -c deploymentId=<deploymentId> -c tlsMode=http
```

Deploy with Route 53 managing the A record in an existing hosted zone:

```bash
pnpm --filter @opencode-bazook/infra run deploy --profile <profile> \
  -c deploymentId=<deploymentId> \
  -c dnsMode=route53 -c hostedZoneId=Z1234567890ABC
```

Override the Route 53 record name with a bare FQDN:

```bash
pnpm --filter @opencode-bazook/infra run deploy --profile <profile> \
  -c deploymentId=<deploymentId> \
  -c dnsMode=route53 -c hostedZoneId=Z1234567890ABC \
  -c hostname=opencode.example.com -c recordName=opencode.example.com
```

`hostedZoneId` is required when `dnsMode=route53`. In `manual` mode no DNS resources are created and supplied DNS settings are validated but not used for stack resources. In `route53` mode the A record targets the Elastic IP; Route 53 is Caddy-only, so placement is always internet-gateway and never NAT. IPv4 only; there is no AAAA record.

For Tailscale exposure, deploy into an IGW-routed or NAT-routed existing VPC. Without `subnetId`, the resolver still prefers IGW over NAT and falls back to NAT only when no usable IGW subnet exists. To pin a NAT subnet, pass `-c exposure=tailscale -c subnetId=subnet-...`; Caddy rejects NAT placement.

Deploy Tailscale Serve or Funnel as shown in [Tailscale exposure](#tailscale-exposure). The deploy waits for CloudFormation stack completion, which waits for the Instance CreationPolicy bootstrap-readiness signal for up to 10 minutes. Failure or timeout rolls back and deletes the failed Instance; bootstrap success means packages, secrets, OpenCode loopback health, Caddy or Tailscale Serve/Funnel, and cron are ready on the Instance. External reachability of `OpenCodeUrl` (DNS, certificates, or client network) is not part of readiness.

### AMI context cache refresh

The stack uses `MachineImage.fromSsmParameter` for the Canonical Ubuntu 24.04 amd64 parameter with `cachedInContext: true`. The first synthesis without a cached value queries SSM and writes a context entry to `packages/infra/cdk.context.json` under a key like:

```text
ssm:account=<account>:parameterName=/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id:region=<region>
```

Until that entry exists, synthesis needs `ssm:GetParameter` permission on the public Canonical parameter. The resolved AMI ID is embedded in the template; the stack creates no SSM parameter resource.

To pick up a newer Canonical AMI:

1. Snapshot and run a final S3 backup first. An AMI change replaces the EC2 instance and loses the root disk, Workspace, local backups, and Tailscale node state.
2. Delete the `ssm:...parameterName=/aws/service/canonical/...` entry from `packages/infra/cdk.context.json` (or remove `packages/infra/cdk.context.json`), run `pnpm --filter @opencode-bazook/infra run synth --profile <profile> -c deploymentId=<deploymentId>` or `pnpm --filter @opencode-bazook/infra run diff --profile <profile> -c deploymentId=<deploymentId>` with SSM permissions to refresh it, then deploy with the same `deploymentId`.
3. Confirm `ImageId` changed before applying. Clean up the old Tailscale device and refresh a consumed single-use Tailscale auth key as needed in [Update, replace, and reinstall](#update-replace-and-reinstall).

### Existing backup bucket and import

A fresh `pnpm --filter @opencode-bazook/infra run deploy --profile <profile> -c deploymentId=<deploymentId>` creates the private retained S3 bucket in the `OpenCodeBazook-<deploymentId>` stack with the configured `bucketName` (default `opencode-bazook-<deploymentId>`). The bucket uses Block Public Access all on, SSE-S3, versioning off, enforced SSL, and retain policies. The instance role is granted scoped access to `backups/*` by the stack's inline IAM policy; there is no bucket access propagation retry or manual grant step. A different `deploymentId` derives a different default bucket and independent stack; a legacy `OpenCodeBazook` stack and bucket are untouched.

If an S3 bucket with that name already exists from an earlier deployment of the same Deployment id or another owner and you want to keep its backups, import it into the `OpenCodeBazook-<deploymentId>` stack before deploying:

```bash
pnpm --filter @opencode-bazook/infra run cdk deploy --import-existing-resources --profile <profile> -c deploymentId=<deploymentId>
```

Use `pnpm --filter @opencode-bazook/infra run cdk import --profile <profile> -c deploymentId=<deploymentId>` instead only when the `OpenCodeBazook-<deploymentId>` stack already exists and you are adopting the bucket into it. The bucket name must match `bucketName`. Import does not validate property values; follow with a deploy and drift check:

```bash
pnpm --filter @opencode-bazook/infra run deploy --profile <profile> -c deploymentId=<deploymentId>
pnpm --filter @opencode-bazook/infra run diff --profile <profile> -c deploymentId=<deploymentId>
aws s3api get-bucket-versioning --bucket <BucketName> --region <region>
aws s3api get-bucket-encryption --bucket <BucketName> --region <region>
aws s3api get-public-access-block --bucket <BucketName> --region <region>
```

Because the instance role's permissions come from the stack role policy, the instance does not need manual bucket authorization after replacement. Bootstrap secrets come from Parameter Store, not the bucket, so first boot does not wait on bucket reachability.

## Access and secrets

### SSH access

Retrieve the stack-created key pair's private key from the SSM SecureString parameter `/ec2/keypair/<key-pair-id>`:

```bash
KEY_ID=$(aws ec2 describe-key-pairs \
  --key-names opencode-bazook-<deploymentId>-key --region <region> \
  --query 'KeyPairs[0].KeyPairId' --output text)
aws ssm get-parameter \
  --name "/ec2/keypair/$KEY_ID" --with-decryption --region <region> \
  --query Parameter.Value --output text > opencode-bazook-<deploymentId>-key.pem
chmod 400 opencode-bazook-<deploymentId>-key.pem

ssh -i opencode-bazook-<deploymentId>-key.pem ubuntu@<PublicIp>
```

The key pair is ED25519/PEM. The private key is not in the CloudFormation template, user data, bucket, or outputs. Save the key before destroying the stack; the key pair is a stack resource. TCP 22 is open to IPv4 in both exposure modes, but direct internet SSH requires a public IPv4 address: it works on internet-gateway placement with `PublicIp`, and is unavailable on NAT placement where `PublicIp` is empty. Use [SSM Session Manager access](#ssm-session-manager-access) for NAT placement.

### SSM Session Manager access

The instance role includes `AmazonSSMManagedInstanceCore`, and the user-data stub installs/enables `amazon-ssm-agent.service` before downloading the bootstrap asset. Use SSM Session Manager when SSH is unavailable or as a recovery path; no inbound port or bastion is required beyond the agent's outbound connection. On NAT placement it is the administrative access path because there is no public IPv4 address.

```bash
INSTANCE_ID=$(aws ec2 describe-instances --region <region> \
  --filters "Name=tag:deployment,Values=<deploymentId>" "Name=tag:Name,Values=<InstanceName>" "Name=instance-state-name,Values=running" \
  --query 'Reservations[0].Instances[0].InstanceId' --output text)
aws ssm start-session --target "$INSTANCE_ID" --region <region>
```

Install the AWS Session Manager plugin locally for interactive sessions. Verify registration with `aws ssm describe-instance-information --region <region> --filters Key=InstanceIds,Values=$INSTANCE_ID`. If the SSM agent is not yet registered, wait for user data; check `/var/log/opencode-user-data.log` through console/SSH if available. Session Manager is available early because the stub starts the agent first, which helps inspect a running Instance during bootstrap or after success; a failed fresh stack rolls back and deletes the failed Instance.

### Read and update secrets

Secrets are stored only in the SSM SecureString parameter `/opencode-bazook/<deploymentId>/secrets.env` (derived from `deploymentId`, with no override). Read it with decryption:

```bash
aws ssm get-parameter --name /opencode-bazook/<deploymentId>/secrets.env \
  --with-decryption --region <region> --query Parameter.Value --output text
```

On the instance, `opencode-secrets.service` fetches it into root-owned `/opt/opencode/secrets.env` mode `0600`. View locally with `sudo cat /opt/opencode/secrets.env` or `sudo systemctl status opencode-secrets.service --no-pager`. Do not commit, paste, or log secret values.

When a Local connector Deployment succeeds and generated a new password (the Secrets parameter was absent before deploy), the succeeded Deployment screen offers **Reveal password once**. Clicking consumes the one-time slot, displays the password with a copy action and warning, and clears it locally when hidden or on navigation/unmount. Reloading before clicking still allows reveal; after clicking, refresh/navigation never offers it again, and connector restart forgets an unrevealed slot. An existing Secrets parameter is not revealed, and missing `ssm:GetParameter` or decrypt permission still allows the Deployment to succeed while showing permission guidance. The Secrets parameter, SSM Session Manager, SSH, and MOTD remain the break-glass sources.

To add or change provider keys (for example an API key used by OpenCode), update the parameter rather than editing only the local file:

```bash
umask 077
aws ssm get-parameter --name /opencode-bazook/<deploymentId>/secrets.env \
  --with-decryption --region <region> --query Parameter.Value --output text > secrets.env
# Edit secrets.env: preserve the OPENCODE_PASSWORD= line and add/update provider KEY=VALUE lines.
aws ssm put-parameter --name /opencode-bazook/<deploymentId>/secrets.env \
  --type SecureString --overwrite --value file://secrets.env --region <region>
rm -f secrets.env
```

Then refresh the local file and load the new environment into OpenCode:

```bash
sudo systemctl restart opencode-secrets.service
sudo systemctl restart opencode.service
sudo systemctl status opencode-secrets.service opencode.service --no-pager
```

Restarting `opencode-secrets.service` rewrites `/opt/opencode/secrets.env` from the parameter; restarting `opencode.service` makes the running server load the new protocol environment. Provider credentials managed inside OpenCode's own auth flow or database are separate from this env file. The default AWS-managed `aws/ssm` key encrypts the SecureString; customer-managed KMS keys are not supported by the instance policy.

To transfer an existing password to a fresh deployment, create the parameter before first boot with the desired env file:

```bash
chmod 0600 secrets.env
aws ssm put-parameter --name /opencode-bazook/<deploymentId>/secrets.env \
  --type SecureString --value file://secrets.env --region <region>
```

If the parameter does not exist at first boot, `fetch-secrets.sh` generates `OPENCODE_PASSWORD=$(openssl rand -hex 32)` and creates it with `PutParameter` without overwrite. When the parameter already exists, it reads with decryption. Replacing the instance within the same Deployment (`deploymentId`/stack) reuses the parameter and password. A new Deployment uses a different `deploymentId`-derived parameter path and generates a new password unless you create that new parameter first; changing `instanceName` alone does not change the parameter path.

### Change the server password

Rotating the password revokes every paired session because session tokens are signed with a key derived from the server password. Change it deliberately.

1. Update the Secrets parameter with the new `OPENCODE_PASSWORD` line (preserving provider keys), using `put-parameter --type SecureString --overwrite --value file://secrets.env`.
2. On the instance, refresh the local env file with `sudo systemctl restart opencode-secrets.service` and verify the new value is present in `/opt/opencode/secrets.env` without printing it unnecessarily.
3. Stop `opencode.service`, update the managed service password as `ubuntu`, start it, and verify health:

```bash
sudo systemctl stop opencode.service
opencode service set password '<new-password>'
sudo systemctl start opencode.service
sudo systemctl status opencode.service --no-pager
sudo bash -c 'set -a; . /opt/opencode/secrets.env; set +a; curl -fsS -u "opencode:${OPENCODE_PASSWORD}" http://127.0.0.1:49374/api/info'
```

`opencode service set password` writes `/home/ubuntu/.config/opencode/service.json`. The managed service uses that file; bootstrap, health checks, and the update script read `/opt/opencode/secrets.env`. Update both as above. Never update the local file or `service.json` alone.

## Update, replace, and reinstall

### Replacement semantics

EC2 `UserData` is derived from the CDK bootstrap asset URI. The Instance sets `userDataCausesReplacement: true`, and staging any change to the rendered bootstrap changes the asset hash/key/URI. Therefore any config or asset change that changes the rendered bootstrap replaces the EC2 instance instead of updating it in place. In practice almost all deployment context changes do this, including `exposure`, `hostname`, `opencodeVersion`, `backupRetentionDays`, `bucketName`, `instanceType`-independent tokens, scripts/assets, MOTD, Caddyfile, and Tailscale settings or `tailscaleAuthKeyParameterName`. Changing `instanceName` only changes display/tag names (`Name`, security group/EIP/role names) and descriptions; it no longer derives the key pair name, Secrets parameter path, or default Tailscale auth parameter. Changing `deploymentId` creates a new `OpenCodeBazook-<deploymentId>` stack rather than replacing this Deployment's instance. Changes to `subnetId` replace placement; changing placement between internet-gateway and NAT egress also creates or removes the Elastic IP and association. An AMI change replaces the image. CloudFormation may stop/start the instance when changing `instanceType`; verify interruption behavior for your account. Changes to `dnsMode`, `hostedZoneId`, or `recordName` in Caddy mode only affect the Route 53 record and do not replace the instance.

**Replacement warning.** Before any deploy expected to replace the instance:

1. Run a final S3 backup on the existing instance: `sudo /opt/opencode/bin/backup-sync.sh`. Optionally copy newer local artifacts/workspace changes out of the instance.
2. Take a snapshot before the replacing deploy if you need data newer than the last DLM snapshot:

   ```bash
   INSTANCE_ID=$(aws ec2 describe-instances --region <region> \
     --filters "Name=tag:deployment,Values=<deploymentId>" "Name=tag:Name,Values=<InstanceName>" "Name=instance-state-name,Values=running" \
     --query 'Reservations[0].Instances[0].InstanceId' --output text)
   VOLUME_ID=$(aws ec2 describe-volumes --region <region> \
     --filters "Name=attachment.instance-id,Values=$INSTANCE_ID" "Name=attachment.device,Values=/dev/sda1" \
     --query 'Volumes[0].VolumeId' --output text)
   aws ec2 create-snapshot --volume-id "$VOLUME_ID" --region <region> \
     --description "pre-replacement <InstanceName>" \
     --tag-specifications 'ResourceType=snapshot,Tags=[{Key=project,Value=opencode-bazook},{Key=managed-by,Value=cdk},{Key=deployment,Value=<deploymentId>},{Key=opencode-bazook-version,Value=<infra-package-version>}]'
   ```

3. For Tailscale exposure, remove the owned handler and clean up the old device before replacing:
   - On the old instance if reachable: `sudo /opt/opencode/bin/tailscale-setup.sh remove`, then optionally `sudo tailscale logout`.
   - Delete or deauthorize the old Tailscale device in the admin console, or choose a new `tailscaleHostname`, to avoid duplicate MagicDNS names. Verify setup refuses on mismatch rather than creating duplicates.
   - If the configured SecureString held a single-use auth key that was already consumed, store a fresh tagged key in the parameter before deploy. Missing/invalid keys fail first boot and roll back the deployment; storing fresh avoids a failed deploying replacement.
4. Deploy with the same `deploymentId` and stack `OpenCodeBazook-<deploymentId>`. The replacement loses the root EBS disk, `/home/ubuntu/workspace`, local `/opt/opencode/backups`, local service config, and Tailscale node state. It keeps the retained S3 bucket and backups, the Secrets parameter for the same Deployment id/stack, and the stack-managed Elastic IP allocation only for internet-gateway placement. NAT placement has no Elastic IP; moving placement from IGW to NAT releases it, and moving from NAT to IGW creates one. Changing `deploymentId` creates a new independent stack and fresh derived resources; changing `instanceName` only changes display/tag names; an overridden `bucketName` can point at a different bucket. Verify drift and retained resources.
5. After a successful deploy, bootstrap readiness has been signalled; wait for SSM registration if needed. Check `/var/log/opencode-user-data.log` and `/var/log/opencode-bootstrap.log` or `sudo journalctl -u opencode-secrets.service opencode.service`. Then restore OpenCode data from [S3 backups](#restore-state-from-s3-backups), re-clone Workspace repositories from upstream git remotes, and restore any local-only files from your snapshot/notes. Retrieve the SSH private key if the key pair changed (for example on a new Deployment stack); on NAT placement use SSM Session Manager instead of SSH because `PublicIp` is empty.

If you want a clean first boot, changing any UserData-rendering setting replaces the instance automatically; there is no in-place config sync step or loader-hash workflow.

### Tailscale exposure

`exposure=tailscale` replaces Caddy with Tailscale Serve for tailnet HTTPS or explicit Tailscale Funnel for public HTTPS. OpenCode still listens only on `127.0.0.1:49374`. Caddy is not installed or configured. The security group opens only inbound TCP 22; no Route 53 record is created. The stack still has one instance, one private retained S3 bucket, one DLM policy, and the same five outputs. `Hostname` and `OpenCodeUrl` use `tailscaleHostname`. Tailscale placement accepts internet-gateway or NAT-gateway egress. Elastic IPs are conditional: internet-gateway placement allocates one and sets `PublicIp`; NAT-gateway placement allocates none, has no public IPv4 address, and sets `PublicIp` to `""`. Without `subnetId`, IGW is still preferred over NAT.

| Mode                                           | Entry point                      | Inbound security-group TCP | DNS and TLS                               | Access control                        |
| ---------------------------------------------- | -------------------------------- | -------------------------- | ----------------------------------------- | ------------------------------------- |
| `exposure=caddy` (default)                     | Caddy on public 80 and 443       | 22, 80, 443                | `manual` or `route53`, Caddy certificates | OpenCode auth                         |
| `exposure=tailscale`, `tailscaleAccess=serve`  | Tailscale Serve on tailnet HTTPS | 22 only                    | `manual` only, Tailscale certificate      | Tailnet grants/ACLs and OpenCode auth |
| `exposure=tailscale`, `tailscaleAccess=funnel` | Tailscale Funnel on public HTTPS | 22 only                    | `manual` only, Tailscale certificate      | Anyone with the URL and OpenCode auth |

#### Prerequisites

- Use a Tailscale tailnet with admin access. `tailscaleHostname` must be exact `<device-label>.<tailnet-label>.ts.net` with lowercase DNS labels, one tailnet label, no scheme, and no trailing dot. It is not the CDK `hostname` value. Use an existing MagicDNS suffix.
- Enable **MagicDNS** and **HTTPS Certificates** for the tailnet in the Tailscale admin console. Setup checks `.CertDomains` before Serve or Funnel and fails closed if no certificate domain covers `tailscaleHostname`.
- Define the node tag `tag:opencode-bazook` and grant tailnet access to the chosen HTTPS port. Setup verifies the node has this tag and that MagicDNS matches the configured suffix. This example policy fragment is for the admin console; adapt it to your tailnet. The stack never edits tailnet policy:

```json
{
  "tagOwners": {
    "tag:opencode-bazook": ["autogroup:admin"]
  },
  "grants": [
    {
      "src": ["autogroup:member"],
      "dst": ["tag:opencode-bazook"],
      "ip": ["443"]
    }
  ],
  "nodeAttrs": [
    {
      "target": ["tag:opencode-bazook"],
      "attr": ["funnel"]
    }
  ]
}
```

Adjust the grant source, destination port, and `nodeAttrs` for your policy. The destination port is `443`, `8443`, or `10000`. Omit the Funnel node attribute unless you intend to use Funnel. Public Funnel access is not protected by tailnet grants and is gated only by OpenCode authentication.

- Create a tagged auth key in the Tailscale admin console for `tag:opencode-bazook`. Use a preauthorized, non-ephemeral key, preferably single-use with a short expiry. Save it locally as `tailscale-auth.key` with mode `0600` and store it in an operator-managed Parameter Store SecureString in the deployment account and region. The default parameter path is `/opencode-bazook/<deploymentId>/tailscale-auth-key`; override only the public name/path with optional `-c tailscaleAuthKeyParameterName=...`:

  ```bash
  chmod 0600 tailscale-auth.key
  aws ssm put-parameter \
    --name /opencode-bazook/<deploymentId>/tailscale-auth-key \
    --type SecureString --value file://tailscale-auth.key --region <region>
  ```

  Use `--overwrite` only when rotating. Use the default AWS-managed `aws/ssm` key; the stack creates no customer-managed KMS key and no `kms:Decrypt` statement. Never put the auth key value in CDK context, user data, templates, outputs, `secrets.env`, MOTD, logs, or backups. Only `tailscaleAuthKeyParameterName` is read as public config; an unknown `tailscaleAuthKey` context key is ignored.

- Only tagged auth keys are supported. OAuth client enrollment, Headscale, `--login-server`, custom Tailscale domains, and multi-label tailnet suffixes are not supported.
- The instance needs outbound IPv4 access to Tailscale control and DERP servers. The security group allows all IPv4 egress. Inbound UDP 41641 is not opened; Tailscale uses its outbound tunnel, NAT traversal, and DERP.

#### Deploy Tailscale Serve or Funnel

Serve is the default Tailscale access mode and the non-public option. Deploy with:

```bash
pnpm --filter @opencode-bazook/infra run deploy --profile <profile> \
  -c deploymentId=<deploymentId> \
  -c exposure=tailscale -c tailscaleHostname=box.tail1234.ts.net
```

In a NAT-only VPC, omit `subnetId` and the resolver selects a NAT-routed subnet after finding no usable IGW subnet. To pin a NAT subnet explicitly, keep `exposure=tailscale` and add `-c subnetId=<nat-subnet-id>`; the same route, AZ, BPA, and NAT cut-off checks apply. Caddy exposure rejects NAT placement.

Explicit Funnel on a non-default port:

```bash
pnpm --filter @opencode-bazook/infra run deploy --profile <profile> \
  -c deploymentId=<deploymentId> \
  -c exposure=tailscale -c tailscaleHostname=box.tail1234.ts.net \
  -c tailscaleAccess=funnel -c tailscaleHttpsPort=8443
```

Tailscale mode requires `dnsMode=manual` (default) and rejects `dnsMode=route53` and `tlsMode=http`. `tailscaleHttpsPort` accepts only `443`, `8443`, or `10000`. `OpenCodeUrl` includes `:8443` or `:10000` when the port is not 443.

There is no Tailscale deployment trigger, Lambda, custom resource, bucket auth-key object, bucket setup-script object, or loader. The full rendered `tailscale-setup.sh` is part of the CDK bootstrap asset and installed at `/opt/opencode/bin/tailscale-setup.sh` mode `0750` during first boot. `bootstrap-tailscale.sh` enables OpenCode and cron, then runs `tailscale-setup.sh apply`. The setup script reads the auth key directly from Parameter Store using the instance role's scoped `ssm:GetParameter` when enrollment or `--reauth` is needed.

The standalone `pnpm --filter @opencode-bazook/infra run render:tailscale-setup` command remains available for offline inspection of the rendered script (for example, to review config before deploy):

```bash
CDK_DEFAULT_ACCOUNT=<account> CDK_DEFAULT_REGION=<region> \
  pnpm --filter @opencode-bazook/infra run render:tailscale-setup \
  -c deploymentId=<deploymentId> \
  -c exposure=tailscale -c tailscaleHostname=<device>.<tailnet>.ts.net \
  > tailscale-setup.rendered.sh
```

Include `-c deploymentId=<deploymentId>`, `-c instanceName=...`, `-c bucketName=...`, `-c tailscaleAccess=funnel`, and `-c tailscaleHttpsPort=8443` or `10000` when inspecting the exact deployment output.

#### Fresh deployment: deploy and verify

A fresh Tailscale deployment needs no manual S3 upload and no SSH `apply` step, but it does require the Parameter Store SecureString to be readable by the instance role. Prepare it as above and deploy. The stack deploy waits for CloudFormation completion, which waits for bootstrap readiness for up to 10 minutes and rolls back on failure. SSH is available only on internet-gateway placement; on NAT placement use SSM Session Manager.

1. Deploy the stack with `deploymentId` and `exposure=tailscale` as above.
2. Wait for deployment completion; success means bootstrap `apply` succeeded and signals readiness. A missing, empty, non-SecureString, or unreadable auth key fails first-boot `apply`, signals CloudFormation `FAILURE`, and rolls back and deletes the failed Instance, so the Deployment ends `failed`. Fix the SecureString and redeploy. On an already running Instance, a failed `apply` leaves the MOTD printing `Tailscale Serve not configured` with recovery instructions instead of a dead URL. `Hostname` and `OpenCodeUrl` describe the intended endpoint and become live only after `apply` succeeds.
3. For an already running Instance, inspect recovery status with the installed script (prints the state file read-only). On internet-gateway placement, SSH to `PublicIp`:

   ```bash
   ssh -i opencode-bazook-<deploymentId>-key.pem ubuntu@<PublicIp> \
     'sudo tail -n 200 /var/log/opencode-bootstrap.log'
   ssh -i opencode-bazook-<deploymentId>-key.pem ubuntu@<PublicIp> \
     'sudo /opt/opencode/bin/tailscale-setup.sh status'
   ```

   On NAT placement there is no public IPv4 address; use SSM Session Manager instead: `aws ssm start-session --target <InstanceId> --region <region>`, then run the same commands without SSH.

4. For an already running Instance after a failed enrollment, expired key, or rotation, update the Parameter Store SecureString with a fresh tagged key, then run `sudo /opt/opencode/bin/tailscale-setup.sh apply` or `apply --reauth` for an already enrolled node. If a fresh deployment failed and rolled back, fix the parameter and redeploy because the Instance no longer exists. No bucket refresh step exists because the script reads SSM directly. Deleting the auth key or device from the admin console revokes node access separately.

#### Verify Tailscale Serve or Funnel

Check the security group ports (Tailscale mode opens only TCP 22):

```bash
aws ec2 describe-security-groups --region <region> \
  --filters "Name=tag:deployment,Values=<deploymentId>" "Name=tag:Name,Values=<InstanceName>-sg" \
  --query 'SecurityGroups[0].IpPermissions[].[IpProtocol,FromPort,IpRanges[0].CidrIp]' --output table
```

Expect only TCP 22 from `0.0.0.0/0` in Tailscale mode; no 80 or 443 and no IPv6 ranges. On NAT placement there is no public IPv4 address, so direct internet SSH is unavailable despite the open rule; use SSM Session Manager to run the instance checks. On internet-gateway placement, check the node identity, certificate domains, Serve status, and ownership state on the instance:

```bash
ssh -i opencode-bazook-<deploymentId>-key.pem ubuntu@<PublicIp> \
  'sudo tailscale status --json | jq "{BackendState, DNSName: .Self.DNSName, Tags: .Self.Tags, CertDomains}"'
ssh -i opencode-bazook-<deploymentId>-key.pem ubuntu@<PublicIp> \
  'sudo tailscale serve status --json; sudo cat /opt/opencode/tailscale-serve.state'
ssh -i opencode-bazook-<deploymentId>-key.pem ubuntu@<PublicIp> \
  'sudo /opt/opencode/bin/tailscale-setup.sh status; tailscale version'
```

Expect `BackendState = Running`, `Self.DNSName` matching `tailscaleHostname` ignoring the trailing dot, `Self.Tags` containing `tag:opencode-bazook`, `CurrentTailnet.MagicDNSSuffix` matching the configured suffix, `CertDomains` covering `tailscaleHostname`, and Tailscale `>=1.52.0`. The state file `/opt/opencode/tailscale-serve.state` is root-owned mode `0600` and looks like:

```text
{"version":1,"hostname":"box.tail1234.ts.net","hostport":"box.tail1234.ts.net:443","port":443,"access":"serve","target":"http://127.0.0.1:49374"}
```

Live Serve status should show the exact handler at that hostport and port with `HTTPS == true`. `.AllowFunnel[hostport]` is `true` only for Funnel. The handler target is always `http://127.0.0.1:49374`. Never run `tailscale serve reset`, `tailscale funnel reset`, or legacy `--reset`. Setup preserves unrelated handlers and ports.

Verify access from a granted tailnet device with `OpenCodeUrl` or the MOTD:

```bash
curl -fsS https://box.tail1234.ts.net
```

For Serve, confirm an ungranted tailnet device and the public internet are denied. On internet-gateway placement, `http://<PublicIp>` and `https://<PublicIp>` must be refused because only TCP 22 is open; on NAT placement there is no public IPv4 address. OpenCode authentication still protects the UI after network reachability. For Funnel, anyone with the public URL can reach OpenCode while Funnel is active; verify public reachability deliberately and confirm the Funnel warning in the MOTD. A reboot should leave Serve registered through Tailscale `--bg` persistence without rerunning bootstrap. Verify `tailscaled.service` and Serve status. Serve proxy throughput can be lower than Caddy; use the [SSH loopback tunnel](#connect-from-a-local-tui) if needed or replace back to Caddy.

#### Funnel warning and admin approval

Tailscale Funnel exposes OpenCode to the public internet, not just the tailnet. Anyone with the URL can reach the OpenCode login page; only OpenCode authentication stops them. Tailnet ACLs and grants do not protect a Funnel endpoint. Tailscale advises against Funnel for sensitive data. Use it only when public exposure is explicitly required.

Funnel requires the node attribute or admin enablement for the node, MagicDNS, HTTPS Certificates, and a supported port: `443`, `8443`, or `10000`. `--yes` only suppresses local Tailscale CLI prompts; it cannot grant tailnet admin or node-attribute approval. Setup prints the public-access warning before Funnel registration. If the Funnel command runs but `.AllowFunnel[hostport]` does not become `true` (for example when approval is pending), setup fails without writing the ownership state file and prints prerequisites. The MOTD prints the Funnel public warning only when Funnel is configured and live `AllowFunnel` is active. Turning Funnel off requires explicit `remove` or replacing to another config. Setup never silently downgrades a live public handler to Serve.

#### Diagnostics and recovery

Inspect setup output, state, Tailscale service logs, and connectivity:

```bash
sudo /opt/opencode/bin/tailscale-setup.sh status
sudo systemctl status tailscaled.service --no-pager
sudo journalctl -u tailscaled.service -n 100 --no-pager
sudo tailscale serve status --json
sudo cat /opt/opencode/tailscale-serve.state
tailscale netcheck
aws ssm get-parameter --name /opencode-bazook/<deploymentId>/tailscale-auth-key --with-decryption --region <region> --query 'Parameter.Type' --output text
```

The last command checks only the parameter type; never print the key value unnecessarily. Common failures and recovery:

- **Missing or unreadable SecureString parameter.** First-boot `apply` fails with a message naming the configured parameter (default `/opencode-bazook/<deploymentId>/tailscale-auth-key` or your override). It handles `ParameterNotFound`, access denied for `ssm:GetParameter`, KMS decrypt failures, non-SecureString parameters, and missing/empty values. Because readiness gating waits for `apply`, a fresh deployment fails and rolls back with CloudFormation failure details; fix the parameter before redeploying. On an already running Instance, create or update the parameter as a SecureString in the deployment region and run `sudo /opt/opencode/bin/tailscale-setup.sh apply` (or `apply --reauth`). Confirm the instance role has `ssm:GetParameter` on the exact ARN (Tailscale exposure only); recreate the stack with `exposure=tailscale` if the stack was originally Caddy.
- **Expired, consumed, or rejected auth key.** `tailscale up` fails; for a fresh deployment, store a fresh tagged preauthorized key and redeploy after rollback. On an already running Instance, store a fresh key and rerun `apply` (or `apply --reauth` for an already enrolled node). A single-use key is consumed on first enrollment, so plan a fresh key for any later reauth or replacement. Never log or paste the key.
- **MagicDNS or HTTPS Certificates disabled, or certificate does not cover hostname.** Setup fails before Serve/Funnel if `.CertDomains` does not cover `tailscaleHostname`. Enable MagicDNS and HTTPS Certificates in the admin console, confirm `CertDomains` covers the hostname, and rerun `apply`.

## Teardown and redeploy

### Delete a Deployment from the Local connector

From the Deployment list (`/`) or details page (`/deployments/$id`), choose Delete on a terminal Deployment (`succeeded` or `failed`) whose deletion state is not already `deleting` or `deleted`, then type `confirm` in the confirmation dialog. The dialog warns that the CloudFormation stack deletion removes stack-managed infrastructure while the backup bucket and backups, EBS snapshots, and Secrets parameter remain. The API equivalent is authenticated `DELETE /deployments/:id`, which returns 202 with the snapshot in `deleting` state; the connector resolves the stack from the Deployment record.

Deletion is asynchronous and uses the target region and AWS profile captured internally for that Deployment, which are never exposed in snapshots, summaries, events, logs, or persisted state. The connector calls CloudFormation `DeleteStack` for the Deployment's own `OpenCodeBazook-<deploymentId>` stack without a retain-resources list, then polls `DescribeStacks` until the stack is missing or `DELETE_COMPLETE` (missing is treated as success). A `DELETE_FAILED` status, CloudFormation error, or poll timeout records deletion state `failed` with a sanitized error and allows retry from the list row or details page. While deletion runs, the list shows a live Deleting spinner/state and refreshes about every second; success removes the row from the list while `GET /deployments/:id` still returns the `deleted` tombstone until history eviction or connector restart.

Deletion locks the connector: only one Deployment or deletion may be active. Deleting a queued or running Deployment returns 409 `deployment_not_deletable`; deleting one already deleting returns 409 `deletion_in_progress`; deleting an already deleted one returns 409 `already_deleted`; any other active Deployment or deletion returns 409 `active_operation`. While a deletion is active, new `POST /deployments` returns 409 `active_operation` and other deletions return 409. Deployment history is in memory per process; a restart clears it and does not rediscover existing stacks.

Deleting one `OpenCodeBazook-<deploymentId>` stack this way or with the manual command below affects only that Deployment. It removes the stack-managed Instance, root volume, security group, key pair, IAM roles/policies, any Elastic IP association/allocation, DLM policy, and optional Route 53 record. The retained private S3 backup bucket keeps billing until you delete it manually; DLM EBS snapshots, SSM SecureString parameters (`/opencode-bazook/<deploymentId>/secrets.env` and the Tailscale auth-key parameter), and Tailscale devices are also outside the stack lifecycle and are not deleted by stack deletion. Clean up the retained bucket, snapshots, and parameters manually when no longer needed. Tailscale device cleanup must be done in the Tailscale admin console; deleting the stack does not deauthorize a node.

### Manual CLI destroy

Destroy one Deployment's stack with its `deploymentId`:

```bash
pnpm --filter @opencode-bazook/infra run destroy --profile <profile> \
  -c deploymentId=<deploymentId>
```

This targets only `OpenCodeBazook-<deploymentId>`. Other Deployment stacks and legacy manually deployed `OpenCodeBazook` stacks are untouched. The same remove/retain behavior and cleanup obligations above apply.

A failed create/rollback stack shell (for example `ROLLBACK_COMPLETE`) is left in place for diagnostics and does not block a later Deployment because each stack name is unique. Inspect it with `aws cloudformation describe-stacks --stack-name OpenCodeBazook-<deploymentId> --region <region>` and `describe-stack-events`; after collecting diagnostics, delete it from the connector as a failed Deployment, with `DELETE /deployments/:id`, with `aws cloudformation delete-stack --stack-name OpenCodeBazook-<deploymentId> --region <region>`, or with the `destroy` command above using the same `deploymentId`. Remove any retained resources separately.

Redeploying with the same `deploymentId` updates or replaces the instance within the same `OpenCodeBazook-<deploymentId>` stack. Redeploying with a new lowercase UUID creates an independent stack and new derived bucket, Secrets parameter, key pair, and Tailscale auth-key parameter (unless overridden); the old Deployment keeps running until its own stack is deleted or destroyed. For replacement safety, follow [Update, replace, and reinstall](#update-replace-and-reinstall).
