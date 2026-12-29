# Architecture

The deployment runs one OpenCode server on one Amazon EC2 Instance in a single `OpenCodeBazook` stack. The stack resolves an existing IPv4 subnet with internet-gateway or NAT-gateway egress and creates the Instance, an EC2 key pair, a security group, an instance role, a CDK S3 bootstrap asset, a tiny EC2 user-data stub, an Elastic IP and association only for internet-gateway placement, a private retained S3 backup bucket, a DLM EBS snapshot policy, an optional Route 53 A record, and five outputs. It creates no VPC, subnet, internet gateway, NAT gateway, route table, or IPv6 resources. It creates no Lambda, deployment trigger, custom resource, SSM parameter resource, or KMS key resource.

The stack uses the OpenCodeBazook identity: `PROJECT = "opencode-bazook"`, stack id `OpenCodeBazook`, default `instanceName = opencode-bazook`, default bucket `opencode-bazook-<account>`, Parameter Store names under `/opencode-bazook/<instanceName>/`, Tailscale node tag `tag:opencode-bazook`, and MOTD path `/etc/update-motd.d/99-opencode-bazook`.

With `exposure=caddy`, the default, Caddy is the only public entry point on TCP 80 and 443, and placement must be an internet-gateway subnet because Caddy needs a public IPv4 entry point. The optional Route 53 record exists in Caddy mode with `route53` DNS only. With `exposure=tailscale`, Caddy is not installed and public inbound TCP is limited to SSH 22; placement may use internet-gateway or NAT-gateway egress, with IGW preferred when both are usable. Tailscale Serve proxies the same loopback OpenCode server over tailnet-only HTTPS. Explicit Tailscale Funnel proxies it over public HTTPS. Tailscale reads the operator-managed auth key directly from Parameter Store; there is no bucket object, upload trigger, Lambda, loader wrapper, or custom resource.

## Repository layout

The repository is a pnpm workspace with the root package `opencode-bazook` as orchestrator and workspace-wide scripts (`pnpm lint`, `pnpm lint:fix`, `pnpm format`, `pnpm format:check`, `pnpm typecheck`, `pnpm test`).

- `apps/web` (`@opencode-bazook/web`): private web application workspace package.
- `apps/server` (`@opencode-bazook/server`): Local connector CLI package, published with bin `opencode-bazook-connector` and built JavaScript in `dist`.
- `packages/infra` (`@opencode-bazook/infra`): the CDK app (`packages/infra/bin/app.ts`), stack and config code (`packages/infra/lib/`), deployment assets (`packages/infra/assets/`), tests (`packages/infra/test/`), and offline render script (`packages/infra/scripts/render-tailscale-setup.ts`). Its scripts are `cdk`, `synth`, `diff`, `deploy`, `destroy`, `render:tailscale-setup`, and `typecheck`.
- `packages/contracts` (`@opencode-bazook/contracts`, private): shared Effect Schema and HttpApi contracts, credential schemas, and fragment encoding/decoding helpers.
- `packages/client-runtime` (`@opencode-bazook/client-runtime`, private): shared browser-safe Effect Local connector runtime and transport primitives used by `apps/web`.

Dependency direction: `packages/contracts` ← `packages/client-runtime` ← `apps/web`; `packages/contracts` → `apps/server` (bundled into the published artifact); `packages/infra` → `apps/server` build (a dev dependency bundled by Vite, with `aws-cdk-lib`, `constructs`, `zod`, and AWS SDK clients externalised as server runtime dependencies). `packages/contracts` imports only `effect` and local modules; `packages/client-runtime` imports only `effect`, `@opencode-bazook/contracts`, and local modules; `packages/infra` imports no other workspace package; `apps/web` never imports `apps/server`; and `apps/server` never imports `apps/web` or `packages/client-runtime`. `packages/contracts/test/import-boundaries.test.ts` enforces both the source imports and workspace package manifests.

Run CDK commands from the repository root with `pnpm --filter @opencode-bazook/infra run <script>`. CDK files such as `packages/infra/cdk.context.json` and `packages/infra/cdk.out` live in the infrastructure package.

### Local connector CLI boundary

The Local connector CLI runs one Effect program for config resolution, consent gating, AWS profile selection, AWS auth verification, server startup, handoff output, and optional browser launch. Argument parsing accepts `--port <n>` and `--port=<n>` as an integer `1..65535` with precedence CLI flag, then `PORT`, then default `48456`, and `--profile <name>`/`--profile=<name>`; invalid or missing values write usage to stderr and exit `2`. Consent shows one orange sentence on an interactive TTY, `This allows <web-origin> to access your AWS CLI and any authenticated contexts.`, printed plain off a TTY, and asks `Do you accept?` (readline `Do you accept? [y/N] ` for non-interactive input); the profile prompt reads `AWS profile (optional)` with the default credential chain placeholder. After consent and before token generation, the CLI selects an explicit profile, prompts on an interactive TTY (non-interactive never prompts), verifies `aws sts get-caller-identity`, and on interactive failure runs `aws login` or `aws sso login --profile <name>` for IAM Identity Center profiles with one re-check; login child output and prompts route to stderr, auth failure exits non-zero before token or handoff, and the resolved identity is cached for the connector lifetime behind authenticated `GET /aws/identity`. Interactive TTYs show a `Checking AWS authentication...` spinner tied to the STS check, an orange `Not logged in to AWS. Starting CLI login...` warning before login, and `Authenticated as: <arn>` as a clack info line after success, while failures keep the existing error path and non-interactive runs have no spinner or styled steps. Browser launch and AWS CLI execution use the Effect `ChildProcessSpawner` platform service, and server lifecycle readiness is bridged through typed Effect callbacks so the listener binds before the handoff is written; bind failures exit non-zero with no handoff or browser launch, and fatal runtime causes go to stderr rather than stdout. The handoff URL `<web-origin>/connect#token=<token>&port=<port>` uses the selected port. After the listener binds, interactive TTYs render a stderr clack note titled `Click to connect` (plain/reset title) with bold-underlined-cyan `Open: <handoffUrl>`, an empty line, and dim `Or paste token manually: <token>`, then a green `➜ Listening on:` plus cyan `http://127.0.0.1:<port>/` line and a clack info waiting line for `Waiting for connection... (Press Ctrl+C to stop)`, omitting the raw stdout handoff; non-interactive runs keep stdout as the exact two-line `Connect URL:`/`Manual token:` handoff with no ANSI styling and no token on stderr. The token appears on stderr only in the interactive TTY box when stderr is a TTY and never in structured logs, errors, or argv. Terminal interaction is the intentional boundary: `apps/server/src/auth/consent.ts` wraps `@clack/prompts` and `node:readline` in Promises, owns the TTY/`NO_COLOR`-gated ANSI styling and clack connect box, and writes injected Node streams because those interactive libraries own stdin/stderr directly. That module is consumed only by the CLI entry layer, never by Effect server services or layers; the top-level `runCli` and Node runtime adapters are the only bridges back to process APIs.

### Local connector deployment boundary

The Local connector exposes its AWS CDK Toolkit Library provisioning boundary behind the authenticated connector API. `packages/infra` exports the reusable `buildOpenCodeBazookApp` builder, default CDK feature-flag context, assets helper, and infra config validation; it is a server dev dependency bundled into the published artifact while `aws-cdk-lib`, `constructs`, `zod`, `@aws-cdk/toolkit-lib`, and AWS SDK clients stay external runtime dependencies. The connector runs Toolkit in-process with `BaseCredentials.awsCliCompatible({ profile })` for an explicit profile or `BaseCredentials.awsCliCompatible()` for the default chain, `fromAssemblyBuilder` with `clobberEnv: false`, explicit account/region/config context, the infra `cdk.json` feature-flag defaults, and a custom IoHost. The IoHost maps Toolkit notifications to Deployment events and answers requests with their defaults so deployment confirmation is unattended and consistent with consent. Synthesis-time network resolution and CloudFormation output retrieval use AWS SDK clients configured with the selected profile and Deployment region.

Deployment API endpoints are auth-protected with the connector bearer token while `GET /health` stays public:

- `POST /deployments` accepts the flat infrastructure context fields plus `region` and optional `stackId` (default and only accepted value `OpenCodeBazook` in this slice). Unknown keys and secret-like fields are rejected; contracts validate shapes and infra's authoritative config schema validates cross-field rules before acceptance, returning typed 400 errors. Account comes from the cached active identity, region defaults to the identity default. Accepted requests return 202 `{ id }` and run asynchronously. At most one Deployment may be queued or running per connector, so a concurrent POST returns typed 409. `POST` never accepts credentials or secrets.
- `GET /deployments/:id` returns a Deployment snapshot with `id`, `stackId`, `status` (`queued`, `running`, `succeeded`, `failed`), `phase` (`queued`, `bootstrapping`, `synthesizing`, `deploying`, `finalizing`), timestamps, `lastSeq`, `truncated`, ordered events (`seq`, `timestamp`, `level`, `message`), non-secret `passwordReveal` (`available: true` or `available: false` with reason `not_succeeded`, `existing_parameter`, `permission_denied`, `unavailable`, or `already_revealed`), and either `outputs` on success or `error` on failure. The optional `?afterSeq=N` query cursor is a non-negative integer and returns only events with `seq > N` while keeping the snapshot `lastSeq` and `truncated`; invalid cursors return typed 400, and repeated polls while running or after completion never repeat earlier events. Unknown ids return typed 404.
- `GET /deployments` returns recent Deployment summaries newest first with `id`, `stackId`, `status`, `phase`, timestamps, `lastSeq`, and `truncated`, without events, outputs, errors, or password reveal state.
- `POST /deployments/:id/password/reveal` is connector-authenticated and returns `{ password }` with `Cache-Control: no-store` at most once for a succeeded Deployment with an available reveal slot. Unknown ids return typed 404; unavailable, non-succeeded, or already-revealed slots return typed 409 `ConnectorPasswordRevealUnavailable` carrying the non-secret `PasswordRevealUnavailableReason` in `reason`. The response is never cached or logged.

`DeploymentService` owns the in-memory registry, single-flight lock, event sequencing, phase transitions, bounded event retention, and background fiber lifecycle in the server layer's scope so server shutdown interrupts active work cleanly. Each Deployment retains at most 1000 events and sets `truncated` once older events are dropped. Event messages are truncated to 4 KiB and redacted for bearer tokens, AWS access keys and secret assignments, and secret environment lines; credentials and login command output never enter event history. The registry retains the last 20 finished Deployments, evicts the oldest finished records first, and never evicts the active Deployment. A `CdkToolkit` adapter boundary separates the Toolkit and AWS calls from the state machine so tests inject deterministic fakes. Before synthesis the adapter calls CloudFormation `DescribeStacks` for the `CDKToolkit` stack in the target account and region. When the stack exists, bootstrapping is skipped and the Deployment proceeds directly to `synthesizing`. When it is missing, the Deployment enters `bootstrapping`, runs Toolkit `bootstrap` for `aws://<account>/<region>` with the selected profile and credentials, then continues synthesizing and deploying the `OpenCodeBazook` stack in the same Deployment without a second job. A bootstrap check access or configuration error and a Toolkit bootstrap failure both mark the Deployment failed in the `bootstrapping` phase with the error and never synthesize or deploy. The real adapter synthesises and deploys the selected stack, then calls CloudFormation `DescribeStacks` for `OpenCodeBazook` and requires the five stack outputs (`PublicIp`, `BucketName`, `Hostname`, `InstanceName`, `OpenCodeUrl`); output retrieval failure marks the Deployment failed with a message noting the stack may have deployed but outputs are unavailable. Synth and deploy failures keep the last reached phase and expose a clear error. No new Deployment phase is added: `deploying` covers CloudFormation waiting after synthesis, including the Instance `CreationPolicy` `ResourceSignal` bootstrap-readiness wait, and `finalizing` retrieves outputs only after stack completion. Creation failure or timeout fails the Deployment in `deploying`; CloudFormation deploy keeps `rollback: true`, so failure or timeout rolls back and deletes the failed Instance. CloudFormation `SignalResource` carries only SUCCESS or FAILURE and no custom failure reason, so the Deployment error reports the CloudFormation failure or timeout while detailed bootstrap logs on the deleted Instance are lost. Deployments are not persisted and are not recovered after connector restart; SSE event streaming and multi-stack support are planned follow-up slices.

For one-time password reveal, the service performs a best-effort SSM `GetParameter` existence check on the Secrets parameter before deploying (without decryption). An existing parameter marks reveal `existing_parameter` and schedules no reveal. Access denied or another read failure marks `permission_denied` or `unavailable` and still runs the Deployment. Only when the parameter was absent before deploy does the service read it with decryption after a successful Deployment, parse the `OPENCODE_PASSWORD=` line using the same first-line and CR-stripping rules as `/opt/opencode/bin/opencode-common.sh`, and hold the password only in a tagged in-memory reveal slot on the Deployment record (`available` with the password, `revealed`, or `unavailable` with a reason); snapshots derive the non-secret `passwordReveal` state from that slot. Success emits a non-secret event; existing-parameter and SSM-permission outcomes emit informative or warning events with `ssm:GetParameter` and default `aws/ssm` decrypt guidance. Failure resets the slot to `not_succeeded`, and `revealPassword` consumes an available slot atomically with `Ref.modify` so concurrent requests return the password at most once and transition the slot to `revealed` (`already_revealed` in snapshots). The secret is excluded from snapshots, summaries, events, logs, browser storage, and persisted state; pruning or connector restart drops unrevealed slots.

The server build copies `packages/infra/assets` to `dist/infra/assets` next to the bundled CLI and resolves that packaged layout at runtime, while source execution falls back to `packages/infra/assets`. The infra default CDK context is bundled into the built JavaScript, and packed-bin smoke tests verify the assets, bundled context, external runtime dependencies, and installed CLI startup.

### Web app and Connect gate

`apps/web` uses the shared contracts and browser-safe client runtime from `packages/client-runtime`. The root route `/` renders the Connect gate when no Connector session exists and the authenticated app shell once connected; the shell shows connector session details, Check connection, Disconnect, and a placeholder Tasks view. The `/connect#token=<token>&port=<port>` route remains the CLI fragment handoff entry: it consumes, validates, and strips the fragment, then replaces the route with `/`. Future authenticated routes use the `RequireConnectorSession` guard to redirect to `/` without a session.

The Connect gate is a full-page responsive split layout with connector status, retry attempts, a setup command with package-manager selector and copy button, manual token and port override inputs, health detection, and browser help. Package-manager commands for `@opencode-bazook/server` are `npx`, `pnpm dlx`, `yarn dlx`, `bunx`, `nubx`, and `vp dlx`; a non-default port appends `--port <port>`. Manual token entry validates with the protected `describe` endpoint and saves only after success in memory plus per-tab `sessionStorage`; no `localStorage` or cookies are used, and the raw token stays out of logs and state. A manual or fragment candidate that fails before verification stays only in memory for retries and is never written to `sessionStorage` until the connector confirms it.

When no usable session is known, including disconnected and rejected-token (401/403) states, the gate polls unauthenticated `GET /health` about every two seconds to show connector detected or not running, but a token is still required. Retryable stored, manual, or fragment credentials (unreachable, connection lost, protocol error) auto-retry about every two seconds with an attempt count and Retry now, stopping on connected, invalid token, forbidden, or disconnected. Pending manual and fragment candidates stay in browser memory until confirmed so retry revalidates them without falling back to stored credentials or saving unverified tokens to `sessionStorage`. A single connector controller mounted at the app root owns initialization, retry attempt counting, and retry/health scheduling so route changes and multiple consumers cannot duplicate or reset retries; each poll waits for the previous probe, and in-flight probes abort on port, state, or mount changes. Connection loss from the app returns to the Connect gate. While connected, the app quietly revalidates with the protected describe endpoint about every five seconds and on window focus or tab visibility; a failed check enters connection-lost and returns to the Connect gate automatically. `packages/client-runtime` provides the `ConnectorHealth` probe, which calls `/health` with no `Authorization` header.

The authenticated Deployment form collects the Size, Access, Region, and Review inputs and submits one `DeploymentRequest`. On the succeeded Deployment progress screen, an explicit `Reveal password once` button appears only when `passwordReveal.available`; clicking calls the reveal endpoint, consumes the one-time slot, displays the password in a copyable read-only field with a copy action and warning, and keeps the password only in mounted component memory until hidden or unmounted. Copy or hide warnings direct the operator to the Secrets parameter, SSM Session Manager, or MOTD for break-glass access. Reloading before clicking still offers reveal because the slot lives in connector memory; after reveal, refresh or navigation shows unavailable/already revealed, and connector restart forgets an unrevealed slot. Existing-parameter, permission-denied, and unavailable states render guidance instead of a reveal button. No password is placed in `localStorage`, `sessionStorage`, URLs, logs, or Deployment events.

Planned follow-up, not implemented in this slice: a read-only account permission/eligibility preflight as an aside in the Deployment form flow, following the read-only reachability model of KiroCrew Remote Crew account permission/eligibility checks. Using the active connector identity/profile, it would probe already-loaded STS identity, EC2 network-resolver read access, CloudFormation stack read access, and SSM read access relevant to the Secrets parameter, then show non-blocking warnings with actionable guidance. Read-only reachability is explicitly not full permission verification because write, PassRole, and decrypt permissions cannot all be verified without writing; the first Deployment remains the real permission test and reports the exact missing action on `AccessDenied`. See the [bootstrap readiness plan](plans/bootstrap-readiness-and-password-reveal.md) and [ADR 0005](adr/0005-bootstrap-readiness-and-one-time-password-reveal.md).

## Deployment shape

The CDK account comes from `CDK_DEFAULT_ACCOUNT` and is required. The region comes from `CDK_DEFAULT_REGION` and defaults to `eu-west-2`. `exposure` defaults to `caddy`. OpenCode binds only to `127.0.0.1:49374` in both modes.

Before stack construction, `buildOpenCodeBazookApp` in `packages/infra/lib/app/build-app.ts` resolves the existing network with `resolveStackNetwork(config, { client })`; `packages/infra/bin/app.ts` and the Local connector's `CdkToolkit` adapter are the entry points that construct an EC2 client and inject it through this one seam. The resolver calls the AWS EC2 API from the synthesis process using the configured region. AWS credentials with EC2 describe permissions are required at synthesis and deploy time. The resolved VPC ID, subnet ID, Availability Zone, and egress kind are passed into the stack as imported attributes; they are not CloudFormation VPC resources.

### Caddy default tree

```text
OpenCodeBazook stack (exposure=caddy, default)
├── existing VPC/subnet resolution (no VPC resources created)
│   ├── explicit subnetId, else default VPC, else region's only VPC
│   ├── subnet available and has active IPv4 0.0.0.0/0 route to IGW (igw-); NAT rejected for caddy
│   ├── AZ offers configured instanceType
│   └── effective per-subnet Block Public Access allows IGW egress (or is off/missing)
├── EC2 KeyPair (<instanceName>-key, ED25519, PEM; private key in SSM /ec2/keypair/<key-pair-id>)
├── SecurityGroup (IPv4 only)
│   ├── ingress TCP 22, 80, 443 from 0.0.0.0/0
│   └── egress all IPv4; no IPv6
├── Instance role + instance profile
│   ├── AmazonSSMManagedInstanceCore
│   ├── S3 backups/* list/get/put/delete only on Backup bucket
│   ├── SSM secrets parameter GetParameter + PutParameter on exact ARN
│   ├── CloudFormation SignalResource + ListStackResources on stack ARN
│   └── CDK bootstrap asset object GetObject only
├── Bootstrap CDK asset (rendered bootstrap + installed files; public config only)
├── EC2 Instance (Ubuntu 24.04 amd64 via Canonical SSM parameter, instanceType default t3.medium)
│   ├── instanceType context, default t3.medium
│   ├── CreationPolicy ResourceSignal: Count 1, Timeout PT10M
│   ├── IMDSv2 required (HttpTokens=required)
│   ├── 80 GiB encrypted gp3 root EBS, /dev/sda1, deleteOnTermination true, tags propagated
│   ├── user data stub: ensure SSM agent, download asset, verify SHA-256, execute bootstrap
│   └── tags Name=<instanceName>, project=opencode-bazook, managed-by=cdk
├── Elastic IP (domain vpc, Name=<instanceName>-ip) + association
├── S3 Bucket (private, retained, name defaults to opencode-bazook-<account>)
│   ├── Block Public Access all on, SSE-S3, versioning off, enforceSSL
│   ├── DeletionPolicy Retain, UpdateReplacePolicy Retain
│   └── backup artifacts under backups/ only
├── DLM LifecyclePolicy (EBS_SNAPSHOT_MANAGEMENT, VOLUME, target tags project/managed-by, daily 03:00 UTC, retain backupRetentionDays)
├── DLM service role (dlm.amazonaws.com; snapshot/tag/describe/delete EC2 actions)
├── Route 53 A record (optional, only caddy + dnsMode=route53; targets EIP, TTL 5 min)
└── outputs: PublicIp (EIP), BucketName, Hostname, InstanceName, OpenCodeUrl
```

### Tailscale exposure tree

```text
OpenCodeBazook stack (exposure=tailscale)
├── existing VPC/subnet resolution (same checks, no VPC resources; IGW preferred, NAT allowed)
├── EC2 KeyPair (<instanceName>-key, ED25519, PEM)
├── SecurityGroup (IPv4 only)
│   ├── ingress TCP 22 from 0.0.0.0/0
│   └── egress all IPv4; no IPv6; no inbound 80 or 443
├── Instance role + instance profile
│   ├── AmazonSSMManagedInstanceCore
│   ├── S3 backups/* list/get/put/delete
│   ├── SSM secrets parameter GetParameter + PutParameter
│   ├── SSM Tailscale auth key parameter GetParameter on exact ARN
│   ├── CloudFormation SignalResource + ListStackResources on stack ARN
│   └── CDK bootstrap asset object GetObject
├── Bootstrap CDK asset
│   ├── rendered bootstrap-tailscale.sh
│   ├── installed files including full rendered tailscale-setup.sh at /opt/opencode/bin/tailscale-setup.sh (0750)
│   └── note: no Caddy files, no loader wrapper, no bucket tailscale objects
├── EC2 Instance (same root volume, IMDSv2, key pair, tags, CreationPolicy ResourceSignal 1/PT10M; no public IPv4 on NAT)
├── Elastic IP + association (internet-gateway placement only; omitted on NAT)
├── S3 Bucket (same private retained backups-only bucket)
├── DLM LifecyclePolicy + service role
├── no Route 53 record (dnsMode must be manual; route53 is rejected)
└── outputs: PublicIp (EIP on IGW, "" on NAT), BucketName, Hostname (tailscaleHostname), InstanceName, OpenCodeUrl (https://<tailscaleHostname>[:port])
```

No Lambda function, trigger custom resource, SSM parameter resource, or KMS key resource exists in either tree. The CDK bootstrap asset is published to the account's CDK bootstrap asset bucket, not to the Backup bucket.

### Existing VPC and subnet selection

`resolveNetwork` in `packages/infra/lib/network/resolve-network.ts` performs the lookup at synth time and creates no resources:

- Selection order is explicit `subnetId` context, then the region's default VPC, then the region's only VPC. An explicit subnet is described directly. Without one, zero VPCs or multiple VPCs with no default fail with instructions to set `subnetId`. When a default exists it wins over other VPCs. Usable IGW candidates are preferred over NAT candidates in both default-VPC and only-VPC discovery; candidates within an egress kind are sorted by subnet ID as the deterministic tie-break. `exposure=caddy` accepts only IGW candidates; `exposure=tailscale` accepts either. Explicit `subnetId` pins use the same route, Availability Zone, Block Public Access, and exposure-compatibility checks; pinning NAT with caddy is rejected, while pinning IGW or NAT with tailscale is accepted only when all checks pass. Failures are aggregated if no subnet works.
- A subnet must exist, report state `available` when present, and have an Availability Zone. Its effective route table is the explicitly associated table, else the main table, else the single route table; an explicitly associated table with no egress does not fall back to the main table. It must contain a default IPv4 route `0.0.0.0/0` whose target is an internet gateway (`igw-`) or NAT gateway (`nat-`) and whose route `State` is `active`. Missing or non-active state (including `blackhole`) is rejected with the target and state named. Transit gateway, instance, network interface, VPC peering, egress-only internet gateway, carrier/local gateway, missing-target, and other targets are rejected with specific errors.
- The subnet's Availability Zone must offer the requested `instanceType` according to `DescribeInstanceTypeOfferings` with location type `availability-zone`.
- Effective per-subnet VPC Block Public Access state comes from `Subnet.BlockPublicAccessStates.InternetGatewayBlockMode`. IGW candidates are rejected in `block-ingress` or `block-bidirectional` mode; `off` or missing state allows them. NAT candidates resolve the route's NAT gateway with `DescribeNatGateways`, read the gateway `SubnetId` (fetching a missing subnet row with `DescribeSubnets`), and are rejected only when the gateway subnet is `block-bidirectional`; `block-ingress`, `off`, and missing state allow them. Any failure to resolve the NAT gateway subnet's BPA state is treated as not cut off: a `DescribeNatGateways` error (including denied `ec2:DescribeNatGateways` on a shared VPC), no matching NAT gateway, a `DescribeSubnets` error for the gateway subnet, or no matching gateway-subnet row all allow the NAT candidate with unknown BPA state. The resolver does not call the global VPC Block Public Access options or exclusions APIs. Explicit `subnetId` pins apply the same BPA and NAT cut-off checks.
- The resolver returns `{ vpcId, subnetId, availabilityZone, egressKind }`. The stack imports these with `Vpc.fromVpcAttributes`: it imports the subnet as public for `igw` and as a private/egress subnet for `nat`, sets `associatePublicIpAddress: false` for NAT, and places the Instance in the resolved subnet in that Availability Zone.

Required synthesis-time EC2 permissions are the EC2 describe actions used by the resolver: `DescribeVpcs`, `DescribeSubnets`, `DescribeRouteTables`, `DescribeInstanceTypeOfferings`, and `DescribeNatGateways`. `DescribeNatGateways` is queried only for NAT candidates, and any failure to resolve the NAT gateway or its subnet's BPA state counts as not cut off, including denied lookups on shared VPCs. The resolver no longer calls or requires `DescribeVpcBlockPublicAccessOptions` or `DescribeVpcBlockPublicAccessExclusions`. If the Canonical AMI lookup is not cached in `packages/infra/cdk.context.json`, synthesis also needs `ssm:GetParameter` on the Canonical public parameter.

### Compute, key pair, access, and EIP

The Instance uses `ec2.KeyPair` named `<instanceName>-key`, type ED25519 with PEM format. CDK exposes the EC2-managed private key SSM parameter through `keyPair.privateKey.parameterName`, whose value is `/ec2/keypair/<key-pair-id>`. The template contains only `AWS::EC2::KeyPair` properties `KeyName`, `KeyType: ed25519`, and `KeyFormat: pem`; no private key material is embedded. There are no SSH context keys. The security group opens TCP 22 to IPv4 in both exposure modes. On internet-gateway placement the Instance has a public IPv4 address, so SSH works with the retrieved private key; on NAT placement there is no public IPv4 address, so direct internet SSH is unavailable despite the open rule. The Instance also attaches the AWS-managed `AmazonSSMManagedInstanceCore` policy, and the user-data stub ensures the SSM agent is installed and enabled early, so SSM Session Manager works without SSH or a public IPv4 address and is the administrative path on NAT placement. Tailscale Serve and Funnel work over outbound IGW or NAT egress. IMDSv2 is required (`HttpTokens: required`).

The AMI is selected with `MachineImage.fromSsmParameter(AMI_SSM_PARAMETER, { os: LINUX, cachedInContext: true })`, where `AMI_SSM_PARAMETER` is `/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id`. CDK resolves the parameter at synthesis and caches the result in CDK context under `ssm:account=<account>:parameterName=<parameter>:region=<region>` in `packages/infra/cdk.context.json`, then uses the resolved AMI ID in the template with the stack's `AWS::SSM::Parameter::Value<String>` bootstrap version parameter. The template creates no SSM parameter resource.

The root block device is fixed: device `/dev/sda1`, 80 GiB gp3, encrypted, `deleteOnTermination: true`. There is no separate data volume. `propagateTagsToVolumeOnCreation: true` propagates the Instance tags (`Name`, `project=opencode-bazook`, `managed-by=cdk`) to the root EBS volume so the DLM policy can target it. The Instance itself also carries `Name=<instanceName>`, `project=opencode-bazook`, and `managed-by=cdk`.

For internet-gateway placement, `AWS::EC2::EIP` allocates an IPv4 Elastic IP with domain `vpc` and tags `Name=<instanceName>-ip`, `project=opencode-bazook`, `managed-by=cdk`, and `AWS::EC2::EIPAssociation` associates it with the Instance. The `PublicIp` output is the EIP public IP, and stack destroy releases the EIP. For NAT placement, no `AWS::EC2::EIP` or `AWS::EC2::EIPAssociation` is created, the Instance has no public IPv4 address, and the `PublicIp` output is the empty string `""`.

### Instance role and least privilege

The instance role trusts `ec2.amazonaws.com` and attaches `AmazonSSMManagedInstanceCore`. Its inline policy has these statements:

- `BackupBucketList`: `s3:ListBucket` on the Backup bucket ARN with `StringLike` condition `s3:prefix = ["backups/*"]`.
- `BackupBucketObjects`: `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` on `arn:aws:s3:::<bucketName>/backups/*`.
- `SecretsParameter`: `ssm:GetParameter` and `ssm:PutParameter` on the exact secrets parameter ARN (`arn:aws:ssm:<region>:<account>:parameter/opencode-bazook/<instanceName>/secrets.env`).
- `TailscaleAuthKeyParameter` (Tailscale exposure only): `ssm:GetParameter` on the exact auth-key parameter ARN.
- `BootstrapAssetRead`: `s3:GetObject` on the exact CDK bootstrap asset object ARN only.
- `BootstrapSignal`: `cloudformation:SignalResource` and `cloudformation:ListStackResources` on the deployment stack ARN (`arn:aws:cloudformation:<region>:<account>:stack/OpenCodeBazook/*`), scoped to this stack.

There is no `kms:Decrypt` statement, no broad wildcard service action grant, no customer-managed KMS key, no bucket access key, and no SSM parameter resource. SecureString reads use the default AWS-managed `aws/ssm` key, which grants decryption to IAM principals in the account through `GetParameter`. A parameter encrypted with a customer-managed KMS key is unsupported by this policy.

### Bootstrap asset and user data

`renderBootstrap` in `packages/infra/lib/user-data/render.ts` builds a standalone bash script at synthesis:

- It selects `packages/infra/assets/bootstrap.sh` for Caddy or `packages/infra/assets/bootstrap-tailscale.sh` for Tailscale.
- It inlines the runtime helpers from `packages/infra/assets/opencode-common.sh` at the `# __COMMON_HELPERS__` placeholder and injects the shared CloudFormation signal fragment from `packages/infra/assets/cloudformation-signal.sh` at the `# __CLOUDFORMATION_SIGNAL_HELPERS__` placeholder (also injected into the user-data stub). The installed `opencode-common.sh` contains only runtime helpers, not bootstrap-only signal code.
- It renders every `INSTALLED_FILES` manifest entry whose `exposures` includes the current exposure as a quoted heredoc at `# __FILES__`, using the TLS variant for the Caddyfile (`Caddyfile` for `auto`, `Caddyfile.http` for `http`).
- It substitutes public tokens from validated config and deployment constants, rejects residual tokens, and rejects content that contains the heredoc marker.

The installed manifest includes `fetch-secrets.sh` (0750), `opencode-common.sh` (0644), `opencode-secrets.service` (0644), `update.sh` (0750), `backup-sync.sh` (0750), `opencode.service` (0644), `opencode-backup.cron` (0644), and exposure-specific files: `tailscale-setup.sh` at `/opt/opencode/bin/tailscale-setup.sh` (0750), `motd-tailscale.sh` at `/etc/update-motd.d/99-opencode-bazook` (0755), or `motd` at the same MOTD target (0755) plus `Caddyfile` at `/etc/caddy/Caddyfile` (0644). The rendered bootstrap contains only public configuration; no secret value is accepted or embedded.

The rendered script is written to a fresh temporary directory by `stageBootstrapAsset` as `bootstrap.sh` (mode 0700) and published as `s3_assets.Asset`. CDK uploads it to the bootstrap asset bucket and provides `s3BucketName` and `s3ObjectKey`. The stack computes its SHA-256 and passes `{ bucket, key, sha256 }` to `renderUserDataStub`.

`renderUserDataStub` produces the small EC2 UserData script with these steps:

1. Redirect stdout/stderr through `tee -a /var/log/opencode-user-data.log` and log the start time and hostname.
2. Ensure `amazon-ssm-agent.service` is active; if missing, install via apt (falling back to snap) and enable/start it. This runs before bootstrap so SSM Session Manager is available to inspect a running bootstrap or a running Instance.
3. Ensure an AWS CLI v2 exists; if absent or not v2, install `ca-certificates`, `curl`, and `unzip`, then run the official AWS CLI v2 installer for the asset download, cleaning up its temporary directory.
4. Download `s3://<assetBucket>/<assetKey>` with `aws s3 cp --only-show-errors --region` into `/usr/local/sbin/opencode-bootstrap.sh`.
5. Verify the embedded SHA-256 with `sha256sum` when non-empty. On download or checksum failure, the stub logs the error and calls a best-effort `signal_user_data_failure` wrapper over the shared CloudFormation signal fragment, which resolves the Instance id via IMDSv2, finds the Instance logical resource id with `aws cloudformation list-stack-resources`, and signals CloudFormation `FAILURE`. Failures before AWS CLI is available rely on the 10-minute timeout.
6. `chmod 0700` the script and `exec /bin/bash` it.

The stub contains only public asset coordinates, stack name, region, hostname, and digest. The renderer enforces raw and base64 size budgets of 16 KiB each; the stub stays far below EC2's UserData limit because the bulk content lives in the asset. There is no `#!/bin/sh` shell wrapper, no gzip+base64 compression stub, and no loader hash fetch.

`renderBootstrap` injects the deployment stack name and region as public bootstrap values. Both bootstrap scripts inject the same shared CloudFormation signal fragment and install its `EXIT` trap after loading common helpers. The trap resolves the Instance id via IMDSv2 and its logical resource id via `aws cloudformation list-stack-resources`, then signals `SUCCESS` only when the full bootstrap exits 0 (with an idempotence guard preventing duplicate signals) or `FAILURE` on non-zero exit. The Instance has a CloudFormation `CreationPolicy` with `ResourceSignal` count 1 and timeout `PT10M`, so stack creation does not complete until the signal arrives. `SignalResource` conveys only SUCCESS or FAILURE and no custom failure reason; failure or timeout rolls back with CloudFormation rollback enabled, deletes the failed Instance, and fails the Deployment. Logs on the deleted Instance are lost; richer preserved diagnostics are out of scope. External reachability of `OpenCodeUrl` is not required for readiness.

### S3 backup bucket

`createBackupBucket` creates a standard S3 `Bucket` with:

- `bucketName` from config, default `opencode-bazook-<account>` and independent of `instanceName`.
- `BlockPublicAccess.BLOCK_ALL`.
- SSE-S3 (`BucketEncryption.S3_MANAGED`).
- Versioning off.
- `enforceSSL: true`, which adds a bucket policy denying non-TLS access.
- `RemovalPolicy.RETAIN` and explicit `DeletionPolicy: Retain` and `UpdateReplacePolicy: Retain`.
- Stack tags `project=opencode-bazook` and `managed-by=cdk`.

The bucket stores only backup artifacts under `backups/`: `opencode-db-<UTC stamp>.db` and non-secret `opencode-config-<UTC stamp>.tar.gz`. It holds no `secrets.env` object and no Tailscale objects. The instance role has only the scoped `backups/*` permissions above. The bucket survives stack destroy and replacement. Redeploying with an existing retained bucket requires importing it first.

### Snapshot policy (DLM)

`createSnapshotPolicy` creates a DLM `AWS::DLM::LifecyclePolicy` with description `<instanceName> daily EBS snapshots`, state `ENABLED`, policy type `EBS_SNAPSHOT_MANAGEMENT`, resource location `CLOUD`, resource type `VOLUME`, and target tags `project=opencode-bazook` and `managed-by=cdk`. Its `Daily` schedule has cron expression `cron(0 3 * * ? *)` (daily 03:00 UTC), `copyTags: true`, and a retention rule of `backupRetentionDays` `DAYS`. The dedicated role trusts `dlm.amazonaws.com` and grants `ec2:CreateSnapshot`, `ec2:CreateTags`, `ec2:DeleteSnapshot`, `ec2:DescribeInstances`, `ec2:DescribeLockedSnapshots`, `ec2:DescribeSnapshots`, `ec2:DescribeTags`, and `ec2:DescribeVolumes` on `*`. Both role and policy carry stack tags.

Snapshots are independent of the nightly S3 backup at 04:30 UTC. Destroying the stack deletes the lifecycle policy and stops future scheduled snapshots; existing snapshots are not deleted by stack destroy and remain for manual cleanup or another retention mechanism.

### DNS and outputs

`createDnsRecord` runs only when `exposure=caddy` and `dns.mode=route53`; Caddy placement is always internet-gateway, so an Elastic IP is present. It imports the existing hosted zone by ID (`HostedZone.fromHostedZoneId`), creates one A record named `<recordName>.` (trailing dot treats it as a bare FQDN), TTL 5 minutes, targeting `eip.attrPublicIp`, and adds a dependency on the EIP. No hosted zone is created. Tailscale mode rejects `dnsMode=route53`, so Route 53 is never used with NAT placement.

The stack always emits five outputs:

| Output         | Value                                                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `PublicIp`     | Elastic IP public address on internet-gateway placement (SSH and manual DNS target); empty string `""` on NAT placement. |
| `BucketName`   | Configured Backup bucket name.                                                                                           |
| `Hostname`     | `hostname` in Caddy mode; `tailscaleHostname` in Tailscale mode.                                                         |
| `InstanceName` | Configured `instanceName`.                                                                                               |
| `OpenCodeUrl`  | `https://<hostname>` (`auto`), `http://<PublicIp>` (`http`), or `https://<tailscaleHostname>[:port]` in Tailscale mode.  |

All five outputs are emitted for NAT placement as well; only `PublicIp` changes to `""`. `OpenCodeUrl` in Tailscale mode describes the intended endpoint; it is reachable only after first-boot `tailscale-setup.sh apply` verifies the node and registers Serve or Funnel. NAT placement is Tailscale-only, so `Hostname` and `OpenCodeUrl` are the Tailscale values and `OpenCodeUrl` does not use `PublicIp`.

## Configuration and user-data synthesis

`CONFIG_CONTEXT_KEYS` in `packages/infra/lib/config/constants.ts` is the exact CDK context boundary read by `loadConfig`. Unknown keys are never read, including a `tailscaleAuthKey` value or removed legacy keys such as `bundleId`, `blueprintId`, and `availabilityZone`. Defaults are: `hostname = opencode.example.com`, `instanceName = opencode-bazook`, `instanceType = t3.medium`, `opencodeVersion = 2.6.4`, `dnsMode = manual`, `tlsMode = auto`, `backupRetentionDays = 30`, `exposure = caddy`, `tailscaleAccess = serve`, and `tailscaleHttpsPort = 443`. `bucketName` defaults to `opencode-bazook-<account>` and is validated even when derived. `subnetId` is optional and validated as a subnet ID. `instanceName` is lowercase letters, digits, and hyphens; `instanceType` matches an EC2 instance type pattern; `hostname`/`recordName` are bare FQDNs.

Exposure and Tailscale validation:

- `exposure` is `caddy` or `tailscale`.
- `tailscaleHostname` is required when `exposure=tailscale`. It must be exactly `<single-device-label>.<single-tailnet-label>.ts.net` with lowercase DNS labels, no scheme, and no trailing dot. It is validated and ignored under `caddy`.
- `tailscaleAccess` is `serve` (default) or `funnel`. `funnel` is rejected under `caddy`; `serve` is ignored under `caddy`.
- `tailscaleHttpsPort` is `443` (default), `8443`, or `10000`, accepting an integer or all-digit string. It is ignored under `caddy`.
- `tailscaleAuthKeyParameterName` is an optional valid Parameter Store name or path (letters, digits, `.`, `_`, `-`, `/`, at most 1011 characters, no empty, `.`, or `..` segments). It defaults to `/opencode-bazook/<instanceName>/tailscale-auth-key`. It holds only the public name, never the secret value, and is ignored under `caddy`.
- Cross-field rules: Tailscale requires `tailscaleHostname`, rejects `dnsMode=route53`, and rejects `tlsMode=http`. `hostname`, `recordName`, and `tlsMode=auto` remain validated but are unused by Tailscale outputs/assets.
- `backupRetentionDays` is an integer from 1 to 3650, default 30, and controls both DLM snapshot retention and S3/local backup pruning.

Resolved config carries `hostname`, `instanceName`, `instanceType`, `subnetId`, `opencodeVersion`, `region`, normalized `dns`, `tlsMode`, `recordName`, derived `bucketName`, derived `secretsParameterName`, `backupRetentionDays`, `exposure`, and `tailscale`. Under `caddy`, `tailscale` is explicitly `undefined`. Under `tailscale`, it is `{ hostname, access, httpsPort, authKeyParameterName }`; the removed `authKeyObject` and `setupScriptObject` fields do not exist.

`UserDataConfig` carries only public fields: `hostname`, `bucketName`, `secretsParameterName`, `region`, `opencodeVersion`, `backupRetentionDays`, `tlsMode`, `exposure`, and public `tailscale` fields; `UserDataValues` adds `stackName`, which the user-data stub and bootstrap use to signal the deployment stack. `template.ts` in `packages/infra/lib/user-data/template.ts` defines the config token table plus a bootstrap-only `__STACK_NAME__` token table that requires `UserDataValues.stackName` at the type level: `__STACK_NAME__`, `__HOSTNAME__`, `__BUCKET__`, `__SECRETS_PARAMETER_NAME__`, `__REGION__`, `__OPENCODE_VERSION__`, `__BACKUP_RETENTION_DAYS__`, `__TLS_MODE__`, Tailscale hostname/access/port/auth-key-parameter/tag tokens, and deployment path tokens from `packages/infra/lib/deployment/constants.ts`. Lazy substitution resolves Tailscale tokens only when present, so Caddy rendering does not depend on Tailscale values. `renderTailscaleSetupScript` renders `packages/infra/assets/tailscale-setup.sh` with the same config at synthesis time and is also exposed through the offline `pnpm --filter @opencode-bazook/infra run render:tailscale-setup` command. The full setup script is installed through the bootstrap asset only in Tailscale mode; it is not a loader and never fetches a script from S3.

## Request path and trust boundaries

### Caddy default

A browser or local TUI connects to the configured hostname on TCP 443. DNS resolves to the Elastic IP (manual A record or stack Route 53 record). The security group admits IPv4 TCP 22, 80, and 443. Caddy terminates TLS, obtains and renews Let's Encrypt certificates with HTTP-01, redirects HTTP to HTTPS, and reverse-proxies to `127.0.0.1:49374` including WebSockets and SSE with `flush_interval -1`.

OpenCode binds only to loopback. Caddy adds no authentication layer; OpenCode owns web authentication and pairing. The Backup bucket and OpenCode server are not public. Caddy requires public TCP 80 and 443, an internet-gateway subnet, and a DNS A record pointing at `PublicIp` (the Elastic IP). `tlsMode=http` serves plain HTTP on port 80 without certificates and is for testing or trusted networks only; it is Caddy-only.

### Tailscale Serve

With `exposure=tailscale` and `tailscaleAccess=serve`, a client on the tailnet resolves `tailscaleHostname` via MagicDNS and connects over HTTPS on `tailscaleHttpsPort` (default 443). Tailscale terminates TLS with a Tailscale HTTPS certificate and forwards to `http://127.0.0.1:49374`. Access requires a matching tailnet ACL or grant to `tag:opencode-bazook` on that port, in addition to OpenCode's own authentication. Serve does not pass Tailscale identity into OpenCode.

The security group opens only inbound TCP 22; public TCP 80 and 443 are closed. The Instance uses outbound IPv4 internet access for Tailscale control/DERP traffic over either internet-gateway or NAT-gateway egress; inbound UDP 41641 is not opened. On internet-gateway placement `PublicIp` is the Elastic IP and SSH target; on NAT placement `PublicIp` is empty and there is no public IPv4 address, so SSM Session Manager is the administrative path while Tailscale Serve and Funnel use outbound connectivity. `Hostname` and `OpenCodeUrl` describe the Tailscale endpoint once `apply` registers the handler. Tailscale Serve requires MagicDNS and HTTPS Certificates; setup verifies node identity, tags, MagicDNS suffix, and certificate domain coverage before registering.

### Tailscale Funnel

With `tailscaleAccess=funnel`, setup registers the same loopback target as a Funnel handler. Tailscale exposes it publicly at `https://<tailscaleHostname>` (plus `:port` for 8443 or 10000) through Tailscale's public ingress over the node's outbound Tailscale connection. Inbound security-group TCP remains 22 only. Funnel requires admin enablement and the `funnel` node attribute; `--yes` suppresses local CLI prompts only. Setup prints a public-access warning and fails without writing ownership state if `AllowFunnel` does not become true.

Funnel has no tailnet network gate: anyone with the URL reaches OpenCode, protected only by OpenCode authentication. Tailscale advises against Funnel for sensitive data.

### Access and secret trust boundaries

- **Network ingress.** SSH TCP 22 is open to `0.0.0.0/0` IPv4 in both modes and is protected by the ED25519 key pair. On NAT placement the Instance has no public IPv4 address, so direct internet SSH is unavailable despite the open rule; use SSM Session Manager. Caddy adds TCP 80/443 IPv4 in Caddy mode only and requires an internet-gateway subnet. Tailscale works over IGW or NAT egress. No IPv6 rules or IPv6 egress exist. There is no bastion. Prefer SSM Session Manager where SSH is unnecessary or unavailable.
- **SSH private key.** EC2 generates the key pair and stores private key material in the EC2-managed SSM SecureString `/ec2/keypair/<key-pair-id>`. It is not in the template, user data, asset, bucket, logs, or outputs. Operators retrieve it with `ec2:DescribeKeyPairs` and `ssm:GetParameter --with-decryption`. The key pair is a stack resource and is deleted when the stack is destroyed.
- **Secrets.** `OPENCODE_PASSWORD` and provider env keys live only in the SSM SecureString parameter `/opencode-bazook/<instanceName>/secrets.env` and in root-owned mode `0600` `/opt/opencode/secrets.env` on the instance. They never enter CDK context, CloudFormation templates, user data, the bootstrap asset, S3 backups, outputs, MOTD, or logs. The default AWS-managed `aws/ssm` key encrypts the parameter; there is no customer-managed KMS key. Any code running as root or `ubuntu` can read the env file; the instance role can also read and overwrite the parameter. The Local connector reads the Secrets parameter with decryption only to hold a newly generated password for one-time reveal after a successful Deployment; the password stays in connector memory only, is returned once with `Cache-Control: no-store`, and never enters snapshots, summaries, events, logs, URLs, browser storage, or persisted state. Existing parameters are not revealed.
- **Tailscale auth key.** The key lives only in its operator-managed SSM SecureString. It is read on the instance directly via the instance role's scoped `ssm:GetParameter`, staged in root-only temporary files, passed via `file:`, and shredded on exit. No key material is logged or stored in S3. The Instance role also has the managed SSM core policy and an instance profile, so IAM principals that can start SSM sessions effectively have root access to the instance.
- **Assets and backups.** The bootstrap asset contains only public config and scripts and is readable by the instance role object-scoped in the CDK bootstrap asset bucket. The Backup bucket is private, TLS-enforced, SSE-S3, unversioned, and holds only backups under `backups/`; database backups contain sessions and possibly provider credentials and must be treated as secrets. Config archives exclude `service.json` and `cli.json`.
- **Deployment credentials.** The operator's AWS credentials must be able to run the network resolver describe calls (`ec2:DescribeVpcs`, `ec2:DescribeSubnets`, `ec2:DescribeRouteTables`, `ec2:DescribeInstanceTypeOfferings`, and `ec2:DescribeNatGateways`; no global BPA options/exclusions calls), read the Canonical AMI SSM parameter on first cache, and deploy the stack resources (CloudFormation, IAM, EC2, S3, DLM, and Route 53 in `route53` mode). The Local connector's pre-deploy bootstrap check uses CloudFormation `DescribeStacks` on `CDKToolkit`; auto-bootstrapping a fresh account or region also requires the standard CDK bootstrap permissions to create or update that stack and its resources (CloudFormation stack and change-set operations, IAM roles and policies, S3 bucket and object access, ECR repository, and an SSM parameter). For one-time password reveal, the connector also needs `ssm:GetParameter` on the Secrets parameter in the Deployment account and region (first without decryption for the existence check, then with decryption after success using the default `aws/ssm` key). Without that permission the Deployment still runs and succeeds, but reveal is unavailable with guidance.

## First boot and secrets

The EC2 Instance launches from the Canonical Ubuntu 24.04 amd64 AMI. Cloud-init runs the small EC2 user data stub from the [Bootstrap asset and user data](#bootstrap-asset-and-user-data) section. CloudFormation keeps stack creation in progress until the Instance signals Bootstrap readiness or the 10-minute CreationPolicy timeout expires; failure or timeout rolls back and deletes the failed Instance. Bootstrap readiness is the full bootstrap exiting zero (not external reachability of `OpenCodeUrl`). Both exposure modes share the baseline: swap, toolchain, Docker Engine and Compose, GitHub CLI, AWS CLI v2, Node.js 24, pnpm 11.24.0, OpenCode installation and version verification, workspace, managed service configuration, health check, helper scripts, and the nightly backup cron. Both bootstrap scripts install an `EXIT` trap after common helpers; exit 0 signals CloudFormation `SUCCESS` after the full flow, and non-zero exit signals `FAILURE`.

### Caddy first boot

`bootstrap.sh` does the following as root, logging to `/var/log/opencode-bootstrap.log` (also console output):

1. Configures a persistent 2 GiB `/swapfile`, using `fallocate` with a `dd` fallback, `swapon`, and `/etc/fstab`.
2. Installs baseline packages (`ca-certificates`, `curl`, `unzip`, `openssl`, `git`, `build-essential`, `python3`, `jq`, `ripgrep`, `libstdc++6`, `libgcc-s1`, `sqlite3`, `cron`), ensures the SSM agent, and adds official repositories for Caddy, Docker Engine with Compose plugin, and GitHub CLI. It enables Docker and adds `ubuntu` to the `docker` group.
3. Installs Caddy and stops it until its configured site is ready.
4. Installs AWS CLI v2 if `aws` is missing or not major version 2, using the official installer. This is a safety net because the user-data stub already installs AWS CLI v2.
5. Installs Node.js 24 from NodeSource and pnpm 11.24.0 globally when missing or at another version.
6. Creates `/opt/opencode`, `/opt/opencode/bin`, root-owned `/opt/opencode/backups` mode `0700`, root-owned `/var/log/opencode-backup.log` mode `0640`, and `/home/ubuntu/workspace` owned by `ubuntu:ubuntu`. It adds `~/.opencode/bin` to `ubuntu`'s `.profile` and `.bashrc`.
7. Installs OpenCode at `opencodeVersion` as `ubuntu` from `https://opencode.ai/v2/install` with `--version <version> --no-modify-path`; verifies `/home/ubuntu/.opencode/bin/opencode` and its version.
8. Writes the manifest files: helper scripts under `/opt/opencode/bin`, systemd units under `/etc/systemd/system`, `/etc/caddy/Caddyfile` for the configured `tlsMode`, `/etc/cron.d/opencode-backup`, and the Caddy MOTD at `/etc/update-motd.d/99-opencode-bazook`.
9. Validates the Caddyfile with `caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`, reloads systemd, enables `opencode-secrets.service` and `opencode.service`, and starts `opencode-secrets.service` to fetch or create the Secrets parameter.
10. Reads `OPENCODE_PASSWORD` from `/opt/opencode/secrets.env`, initializes managed service config as `ubuntu` with `opencode service set hostname 127.0.0.1`, `service set port 49374`, and `service set password <password>` without logging the password, starts/restarts `opencode.service`, and polls `http://127.0.0.1:49374/api/info` with Basic auth `opencode:<password>` for up to 60 attempts at 2-second intervals. Health failure exits non-zero with unit status and journal hints.
11. Enables, starts, or reloads `caddy.service`, verifies it is active, then enables and restarts `cron.service`. It logs completion with the hostname; the `EXIT` trap then signals CloudFormation `SUCCESS` (or signals `FAILURE` on any non-zero exit).

### Secrets fetch in both modes

`opencode-secrets.service` is a `Type=oneshot`, `RemainAfterExit=yes` unit ordered after `network-online.target`. It runs `/opt/opencode/bin/fetch-secrets.sh`. Tailscale exposure does not change this script or the secrets flow.

`fetch-secrets.sh`:

- Calls `aws ssm get-parameter --name <secretsParameterName> --with-decryption --region <region> --output json`.
- On success, extracts `.Parameter.Value` with `jq`, rejects an empty value with instructions to set `OPENCODE_PASSWORD` and provider keys, atomically writes the value to `/opt/opencode/secrets.env` with mode `0600`, and logs only the parameter name.
- On `ParameterNotFound`, switches to create mode: generates `OPENCODE_PASSWORD=$(openssl rand -hex 32)`, writes `OPENCODE_PASSWORD=<value>` to a root-only mode `0600` temp file, and calls `aws ssm put-parameter --name ... --type SecureString --value file://<temp> --region ...` without `--overwrite`. On success it installs the file at `/opt/opencode/secrets.env` mode `0600`. On `ParameterAlreadyExists` it deletes the temp file and returns to read mode.
- Retries `AccessDenied`/`403`/`Forbidden`/`UnauthorizedOperation` responses for up to 40 attempts at 15-second intervals while IAM permissions propagate. KMS/decrypt errors and other errors fail with actionable messages. Values are never logged, and temp files are cleaned on exit.

Operator updates are parameter-first: get the value with decryption, edit the env text (preserving `OPENCODE_PASSWORD` and adding provider keys), overwrite the SecureString with `--overwrite --type SecureString --value file://<file>`, then restart `opencode-secrets.service` to rewrite `/opt/opencode/secrets.env`. Restart `opencode.service` to load the new `EnvironmentFile` values into the running server. Replacing the Instance with the same `instanceName` reuses the parameter and password. Changing `instanceName` derives a different parameter name.

### Tailscale first boot and apply order

With `exposure=tailscale`, `bootstrap-tailscale.sh` installs the baseline, OpenCode, workspace, helper files, service configuration, secrets fetch, and backup cron, omitting all Caddy repositories, packages, validation, units, and Caddyfile. It installs the Tailscale MOTD and the full rendered `/opt/opencode/bin/tailscale-setup.sh` mode `0750` from the bootstrap asset. There is no loader script, no bucket setup-script object, no bucket auth-key object, and no deployment trigger.

After OpenCode is healthy and secrets are loaded, Tailscale bootstrap:

1. Enables and restarts `cron.service` first so nightly S3 backups survive a Tailscale failure.
2. Runs `/opt/opencode/bin/tailscale-setup.sh apply`.
3. On failure, prints `systemctl status tailscaled.service` and recent `journalctl -u tailscaled.service` output, logs `[bootstrap] tailscale failed`, and exits non-zero; the `EXIT` trap signals CloudFormation `FAILURE`. It logs completion only after `apply` succeeds and the trap signals CloudFormation `SUCCESS`.

Because the auth key is read at first boot rather than deploy time, a missing or invalid key makes `apply` fail, so bootstrap exits non-zero, signals `FAILURE`, and CloudFormation rolls back and deletes the failed Instance; the Deployment ends failed. Fix the Parameter Store value and redeploy. On an already running Instance, the MOTD shows `Tailscale Serve not configured` with recovery commands, and the recovery path remains `sudo /opt/opencode/bin/tailscale-setup.sh apply` (or `apply --reauth` if the node was already enrolled).

### tailscale-setup.sh apply, verification, and remove

The installed script owns Tailscale package installation, enrollment, verification, and Serve/Funnel configuration.

- `apply` and `remove` require root, trap cleanup on exit, and acquire an exclusive non-blocking `flock` on `/run/opencode-tailscale.lock`. A concurrent command fails with `another tailscale-setup command is running; wait for it to finish`. `status` is read-only and unlocked and prints the state file without requiring root.
- `apply` accepts no argument or `--reauth`. It validates the port is `443`, `8443`, or `10000`. If a state file exists it must be a regular non-symlink file owned by the caller and match the desired hostname, hostport, port, access, and target. Otherwise it prints state and live status and refuses without mutation.
- It installs or upgrades Tailscale from the official Tailscale Ubuntu package repository if missing or older than `1.52.0`, enables and starts `tailscaled.service`, and waits up to 60 seconds for `BackendState` to be `Running` or `NeedsLogin`.
- If `--reauth` is absent and the node is already `Running`, it skips the auth key fetch, verifies the node, checks certificate domains, and applies Serve/Funnel. Otherwise it fetches the auth key directly from the configured SSM SecureString (`aws ssm get-parameter --name "$K" --with-decryption --output json --region "$R"`) into a fresh root-only `mktemp -d /run/opencode-tailscale.XXXXXX` directory (mode `0700`, files `0600`). It handles `ParameterNotFound`, KMS/decrypt, access-denied, non-SecureString type, missing value, and empty value errors with actionable messages; strips CR/LF; never logs the key; and shreds temp files on exit when `shred` is available. It runs `tailscale up --auth-key="file:<path>" --hostname=<short-name> --advertise-tags="tag:opencode-bazook" --timeout=60s`, adding `--force-reauth` only for `--reauth`, then waits up to 120 seconds for `Running` with a non-empty DNS name.
- Node verification requires `BackendState == Running`, `Self.DNSName` (trailing dot stripped) equal to `tailscaleHostname`, `Self.Tags` containing `tag:opencode-bazook`, `CurrentTailnet.MagicDNSSuffix` equal to the configured suffix, and `MagicDNSEnabled` absent/null or true. `.CertDomains` must contain an entry covering `tailscaleHostname` by exact match, wildcard, or label-boundary suffix. On mismatch it prints observed vs expected values and exits non-zero before Serve/Funnel registration.
- Serve/Funnel application reads normalized `tailscale serve status --json`. It never calls `serve reset`, `funnel reset`, or `--reset`, preserves unrelated listeners, and refuses collisions, orphan TCP listeners, handler drift, inconsistent HTTPS flags, and unsafe visibility changes. It creates with `tailscale serve --bg --yes --https=<port> http://127.0.0.1:49374` or `tailscale funnel --bg --yes --https=<port> http://127.0.0.1:49374` under `timeout 90`, re-reads live status, and verifies the exact handler and expected visibility before atomically writing `/opt/opencode/tailscale-serve.state` (JSON version 1, root-owned `0600`). Funnel warns before registration and fails without writing state if `AllowFunnel` does not become true.
- `remove` with no state file prints `no owned Tailscale Serve handler recorded` and exits 0. Otherwise it validates the recorded state against desired config and live status, runs only `tailscale serve --https=<port> off` or `tailscale funnel --https=<port> off` for the owned handler, confirms the handler is gone, and deletes the state file. It does not stop or disable `tailscaled.service`, uninstall Tailscale, log out the node, modify Parameter Store, or touch tailnet devices.

### MOTD

The Caddy MOTD runs as root at login, reads the live OpenCode version and `OPENCODE_PASSWORD` from `/opt/opencode/secrets.env`, shows the OpenCode URL (using IMDSv2 public IPv4 for `tlsMode=http`), service status for `opencode.service` and `caddy.service`, workspace path, and pairing/TUI commands.

The Tailscale MOTD validates the state file and live `tailscale serve status --json` with `jq` and a 3-second timeout. It shows the URL, pairing/TUI commands, and Funnel warning only when state and live handler/visibility match the desired config. Otherwise it shows `Tailscale Serve not configured`, the node tag, an `aws ssm put-parameter` example naming the auth-key parameter, and the `sudo /opt/opencode/bin/tailscale-setup.sh apply` recovery command.

## Runtime supervision and configuration

- **OpenCode binary.** `/home/ubuntu/.opencode/bin/opencode`, installed as `ubuntu` from the official curl installer at `opencodeVersion`.
- **Managed service configuration.** `/home/ubuntu/.config/opencode/service.json` (mode `0600`, owned by `ubuntu`) is initialized on first boot with hostname `127.0.0.1`, port `49374`, and the fetched password. The service registration lives at `/home/ubuntu/.local/state/opencode/service.json` for `opencode pair`.
- **Systemd supervision.** `opencode.service` runs `/home/ubuntu/.opencode/bin/opencode serve --service` as `ubuntu` with `WorkingDirectory=/home/ubuntu/workspace`, XDG paths, `EnvironmentFile=/opt/opencode/secrets.env`, `Requires=opencode-secrets.service`, `After=network-online.target opencode-secrets.service`, `Restart=always`, and `RestartSec=5`.
- **Caddy.** `/etc/caddy/Caddyfile` uses `hostname` as site address for automatic HTTPS/redirect, or a `:80` catch-all for `tlsMode=http`, reverse-proxying with `flush_interval -1`. Caddy has no auth layer.
- **Tailscale.** `tailscaled.service` comes from the official Ubuntu package; setup requires `>=1.52.0`. Serve/Funnel handlers are registered with `--bg` and persist through Tailscale daemon state across reboots. No additional systemd unit manages Serve. The ownership record is `/opt/opencode/tailscale-serve.state`.
- **Update and backup scripts.** `update.sh` restarts only `opencode.service`. `backup-sync.sh` and `/etc/cron.d/opencode-backup` run in both modes and manage only recognized `backups/*` artifacts.
- **Logs.** Bootstrap logs to `/var/log/opencode-bootstrap.log`; the user-data stub to `/var/log/opencode-user-data.log`; backups to `/var/log/opencode-backup.log`. Systemd logs go to journald for `opencode.service`, `opencode-secrets.service`, `caddy.service`, and `tailscaled.service`. OpenCode uses `SyslogIdentifier=opencode`.
- **Lifecycle caveat.** Use systemd for start/stop/restart. OpenCode `service set` stops the running background process it finds; stop `opencode.service` first when deliberately changing managed service config. OpenCode managed-service mode is an internal contract; verify after upgrades.

## Backup and recovery model

Two independent recovery layers exist in both exposure modes:

1. **DLM EBS snapshots.** Daily at 03:00 UTC, targeting root volumes tagged `project=opencode-bazook` and `managed-by=cdk`, retained for `backupRetentionDays` days. Snapshots capture the whole root disk (local backups, workspace, service state, and Tailscale node state as of snapshot time). They are useful for whole-disk recovery but require manual handling outside the stack.
2. **Nightly OpenCode state backup.** Runs at 04:30 UTC from `/etc/cron.d/opencode-backup` as root via `/opt/opencode/bin/backup-sync.sh`. It creates a SQLite-consistent copy of `/home/ubuntu/.local/share/opencode/opencode.db` and, when present, a tar archive of non-secret config files (`opencode.json`, `opencode.jsonc`, `config.json`; excludes `service.json` and `cli.json`) from `/home/ubuntu/.config/opencode`. Artifacts are written under root-owned `/opt/opencode/backups` mode `0700`, then synced with `aws s3 sync` to `s3://<BucketName>/backups/` using only backup artifact includes. Each new upload is verified with `head-object` ContentLength. Older recognized artifacts are pruned locally and in the bucket beyond `backupRetentionDays`, while the newest valid database and config set are always protected; unrelated objects are untouched. `DRY_RUN=1` and `RETENTION_DAYS` overrides are supported. A missing OpenCode database fails non-zero with a log entry. Workspace repositories are not backed up; upstream git is canonical.

The Backup bucket persists across `pnpm --filter @opencode-bazook/infra run destroy` and Instance replacement because of its retain policies. The Secrets parameter survives with the same `instanceName`, and a stack-managed EIP remains only for internet-gateway placement; NAT placement has no EIP. Stack destroy removes the Instance, root volume, security group, key pair, IAM roles/policies, any EIP association/allocation, DLM policy, and optional Route 53 record. DLM stops scheduling new snapshots; existing snapshots remain and must be cleaned up manually or by another retention policy. Tailnet devices, SecureString parameters, and Backup bucket objects are outside the stack lifecycle. See `docs/runbook.md` for replacement, restore, snapshot cleanup, and migration procedures.

## Replacement, snapshot, and destroy caveats

- **Replacement triggers.** The Instance sets `userDataCausesReplacement: true`. Any config or asset change that alters rendered bootstrap content or asset coordinates changes the `UserData` asset URI and replaces the Instance. In practice this includes exposure, hostname, opencodeVersion, backupRetentionDays, bucketName, scripts/assets, MOTD, Caddy/Tailscale settings, and instanceName token changes. Changing `instanceName` also changes the key pair name, secrets parameter name, default Tailscale auth parameter name, tags, and bucket-independent identity. Changing the AMI (for example after refreshing the Canonical cache), key pair name, subnet/placement, or deleting/recreating the Instance also replaces it; switching placement between IGW and NAT egress also creates or removes the EIP and association. CloudFormation must stop and restart the Instance when changing `instanceType`; verify live interruption behavior if resizing.
- **What survives replacement.** The retained Backup bucket and backups, the Secrets parameter for the same `instanceName`, existing DLM snapshots, and the stack-managed Elastic IP allocation only for internet-gateway placement. NAT placement has no Elastic IP; switching from IGW to NAT releases the allocation, and switching from NAT to IGW allocates one. The root EBS disk, Workspace, local backups, local service config, and Tailscale node identity/state do not survive. Run a final S3 backup and take a snapshot before replacing; delete/deauthorize the old Tailscale device first to avoid duplicate MagicDNS names. Store a fresh Tailscale auth key if the previous key was single-use and consumed.
- **DNS and binding changes.** Changing `dnsMode`, `hostedZoneId`, or `recordName` only changes the Route 53 record when `exposure=caddy`, which requires internet-gateway placement; it does not alter UserData. However changes to `exposure` alter both UserData and security group and replace the Instance. In manual DNS mode update the A record to `PublicIp` on internet-gateway placement; the EIP keeps the same address across replacement while the stack lives. NAT placement has no public IPv4 address, emits `PublicIp` as `""`, and cannot use Caddy or Route 53; Tailscale exposes the endpoint via MagicDNS instead.
