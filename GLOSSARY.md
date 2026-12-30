# Glossary

## Instance

The single Amazon EC2 instance that hosts one Deployment. There is one Instance per Deployment stack. It runs Ubuntu 24.04 amd64 selected through the regional Canonical public SSM parameter, uses an instance type defaulting to `t3.medium` (see `instanceType`), and is placed by [VPC and subnet selection](#vpc-and-subnet-selection) in an existing IPv4 subnet. The stack creates no VPC, subnet, internet gateway, or NAT resources.

The Instance has an Elastic IP associated with it only when placed in a public internet-gateway subnet; NAT-gateway placement has no public IPv4 address and no Elastic IP. It has an IPv4-only security group, an instance role with `AmazonSSMManagedInstanceCore` and least-privilege access to the Backup bucket prefix, Secrets parameter, bootstrap asset object, deployment stack `cloudformation:SignalResource`/`ListStackResources` path, and (in Tailscale mode only) the Tailscale auth key parameter, IMDSv2 required, and a single fixed 80 GiB encrypted gp3 root EBS volume with delete-on-termination. There is no separate data volume. The root volume carries the `project=opencode-bazook`, `managed-by=cdk`, `deployment=<deploymentId>`, and `opencode-bazook-version=<BAZOOK_VERSION>` tags targeted by the [Snapshot policy](#snapshot-policy).

CloudFormation keeps stack creation in progress until the Instance signals [Bootstrap readiness](#bootstrap-readiness) through its `CreationPolicy` `ResourceSignal` (count 1, timeout 10 minutes); failure or timeout rolls back and deletes the failed Instance. Instance `UserData` is a tiny stub referencing the [Bootstrap asset](#bootstrap-asset). Any change to that stub, the rendered bootstrap asset, installed files, or rendered configuration changes the asset URI and replaces the Instance. Changes to the AMI, key pair, placement, or instance name also replace it. Replacement loses the root EBS disk, Workspace, local backups, and Tailscale node state. The retained [Backup bucket](#backup-bucket), the [Secrets parameter](#secrets-parameter) for the same Deployment, and the stack-managed Elastic IP (when present) survive replacement. Run a final backup, take a snapshot, and clean up the old Tailscale device before a replacing deploy.

## Exposure mode

The `exposure` CDK context setting. It is `caddy` by default, or `tailscale`. It selects the public entry point, security-group ingress ports, installed assets, MOTD, DNS rules, TLS rules, and whether stack outputs use the configured `hostname` or a Tailscale MagicDNS name.

With `exposure=caddy`, the security group opens inbound TCP 22, 80, and 443 to IPv4, and the placement must be an internet-gateway subnet because Caddy needs a public IPv4 entry point. With `exposure=tailscale`, it opens inbound TCP 22 only; public TCP 80 and 443 join no rule, and the placement may use either internet-gateway or NAT-gateway egress. Both modes open SSH 22 to `0.0.0.0/0` and allow all IPv4 egress; IPv6 is not configured. On NAT placement there is no public IPv4 address, so direct internet SSH is unavailable even though the rule remains. The [Instance](#instance) `UserData`, rendered bootstrap asset, and installed files depend on the exposure mode, so changing `exposure` replaces the Instance. Route 53 records are created only for `exposure=caddy` with `dnsMode=route53`. `tlsMode=http` is accepted only under `caddy`, and `tailscaleAccess=funnel` is rejected under `caddy`.

## Tailnet

A Tailscale private network and its tailnet policy. The policy covers MagicDNS, HTTPS Certificates, `tagOwners`, ACLs, grants, and node attributes. Devices join with tagged auth keys. The OpenCodeBazook node tag is `tag:opencode-bazook`. In Tailscale Serve mode, tailnet grants and ACLs control which devices can reach `tag:opencode-bazook`. Funnel is public and ignores tailnet grants.

## Tailscale Serve

The tailnet-only HTTPS proxy from Tailscale, used when `tailscaleAccess=serve`. This is the default under `exposure=tailscale`. The setup script registers `tailscale serve --https=<port> http://127.0.0.1:49374`. Serve requires MagicDNS, HTTPS Certificates, and the `tag:opencode-bazook` tag.

Only granted tailnet devices can reach the endpoint, and OpenCode authentication is still required. Serve does not pass Tailscale identity into OpenCode.

## Tailscale Funnel

The public HTTPS exposure from Tailscale, used when `tailscaleAccess=funnel`. It registers the same loopback OpenCode target with `tailscale funnel --https=<port>`. Anyone with the URL can reach it through Tailscale public ingress over the Instance outbound Tailscale connection. The [Instance](#instance) security group still opens inbound TCP 22 only.

Funnel requires MagicDNS, HTTPS Certificates, admin or network policy enablement, and the `funnel` node attribute. OpenCode authentication is the only protection. Tailscale advises against Funnel for sensitive data.

## Tailscale auth key parameter

The operator-managed Parameter Store SecureString holding the Tailscale auth key. The key is tagged `tag:opencode-bazook`, preauthorized, and non-ephemeral. Prefer a single-use key with a short expiry. The parameter name is public configuration. The default is `/opencode-bazook/<deploymentId>/tailscale-auth-key`, overridden with the optional `tailscaleAuthKeyParameterName` CDK context key, validated as a Parameter Store name or path. The secret value is never accepted through CDK context, the template, user data, bootstrap asset, environment, outputs, MOTD, or logs.

The Instance role has `ssm:GetParameter` on the exact parameter ARN only when `exposure=tailscale`. The rendered `tailscale-setup.sh` reads the parameter directly with decryption when it needs to enroll: on first boot when `BackendState` is not `Running`, or when invoked with `apply --reauth`. A `Running` node without `--reauth` skips the parameter and fetches no key. The script stages the key in a root-only temporary directory under `/run/opencode-tailscale.*`, checks for missing, empty, non-SecureString, access-denied, and KMS failures with actionable messages, strips CR/LF, passes the key to `tailscale up --auth-key=file:<path>`, and shreds temporary files on exit. It never logs the key and never writes, updates, or deletes the Parameter Store value. There is no auth-key bucket object, no Tailscale setup script object, no deployment trigger, no Lambda, and no custom resource.

Because Bootstrap readiness includes Tailscale `apply`, a missing or invalid parameter fails first-boot `apply`, signals failure, and causes CloudFormation to roll back the deployment; fix the parameter and redeploy. On an already running Instance, the MOTD shows recovery instructions and no OpenCode URL until setup succeeds. The default AWS-managed `aws/ssm` key handles decryption; the stack creates no customer-managed KMS key and no `kms:Decrypt` policy statement. To rotate, overwrite the SecureString with a fresh tagged key and run `sudo /opt/opencode/bin/tailscale-setup.sh apply --reauth`. A single-use key is consumed on enrollment, so store a fresh key before a later `apply --reauth` or before replacing the Instance. Deleting the parameter or rotating the key does not deauthorize a running device; delete the device in the Tailscale admin console for that. No OAuth client enrollment, Headscale, or custom login server is supported.

## Serve ownership state

The root-owned file `/opt/opencode/tailscale-serve.state`, with mode `0600`. It records the one Serve or Funnel handler owned by this deployment. The record holds version, hostname, hostport, port, access, and target `http://127.0.0.1:49374`.

`apply` writes the file atomically only after live Serve or Funnel verification succeeds. `remove` deletes it after turning off only that owned handler and confirming the handler disappeared. The scripts never use `serve reset`, `funnel reset`, or `--reset`. Malformed, foreign, or mismatched state makes `apply` and `remove` refuse without mutation.

## Backup bucket

A private, retained Amazon S3 bucket in one Deployment stack. Its Deployment default name is `opencode-bazook-<deploymentId>`, independent of `instanceName`, and can be overridden with `bucketName`. It stores only OpenCode backup artifacts under `backups/`: SQLite copies `opencode-db-<UTC stamp>.db` and non-secret config archives `opencode-config-<UTC stamp>.tar.gz`. It does not store `secrets.env` or any Tailscale object.

The bucket has Block Public Access fully enabled, SSE-S3 encryption, versioning off, enforced SSL, and `DeletionPolicy: Retain` with `UpdateReplacePolicy: Retain`. It is independent of the disposable Instance and survives stack deletion and replacement. The Instance role has `s3:ListBucket` with an `s3:prefix` condition for `backups/*` and `s3:GetObject`, `s3:PutObject`, and `s3:DeleteObject` only on `arn:aws:s3:::<BucketName>/backups/*`. Redeploying over a retained or pre-existing bucket requires importing it into the stack first. The Workspace is not backed up.

## Secrets parameter

The single operator-visible Parameter Store SecureString holding the per-Deployment env file, with default and derived name `/opencode-bazook/<deploymentId>/secrets.env`. The value is the full `secrets.env` text: `OPENCODE_PASSWORD=` plus optional provider credentials such as API keys. No secret value is accepted through CDK context, the template, user data, the bootstrap asset, or the Backup bucket. The stack creates no SSM parameter resource and no customer-managed KMS key; SecureString encryption uses the default AWS-managed `aws/ssm` key.

The Instance role has `ssm:GetParameter` and `ssm:PutParameter` on the exact parameter ARN. `opencode-secrets.service` runs `fetch-secrets.sh` as root. On first boot, if the parameter is missing (`ParameterNotFound`), the script generates `OPENCODE_PASSWORD=$(openssl rand -hex 32)`, writes a root-only mode `0600` file, and calls `aws ssm put-parameter --type SecureString` without overwrite. If the parameter already exists, including after a concurrent create race, it reads it with decryption and writes the value to root-only `/opt/opencode/secrets.env` mode `0600`. Access-denied errors retry for up to 40 attempts at 15-second intervals while IAM propagates. Values are never logged.

Reboots and replacement Instances within the same Deployment reuse the same password and provider credentials. A new Deployment derives a different parameter name and a fresh password. To add or change provider keys, update the SecureString with `aws ssm put-parameter --overwrite --type SecureString` and restart `opencode-secrets.service` to refresh `/opt/opencode/secrets.env`; restart `opencode.service` to load the updated environment. To preserve an existing password in a fresh deployment, create the parameter before first boot with the desired env file.

## Bootstrap asset

The CDK `s3_assets.Asset` that carries the full rendered bootstrap script. `renderBootstrap` selects `bootstrap.sh` (Caddy) or `bootstrap-tailscale.sh` (Tailscale), inlines the runtime helpers from `opencode-common.sh`, injects the shared `cloudformation-signal.sh` fragment, injects the exposure-filtered installed files as heredocs, substitutes public config and deployment tokens, and rejects unresolved tokens. The rendered script contains only public configuration and no secrets. It is staged in a temporary directory and uploaded to the CDK bootstrap asset bucket by CDK asset publishing, outside the Backup bucket.

EC2 `UserData` is a tiny stub carrying only the asset bucket, key, optional SHA-256, region, public hostname, and deployment stack name. The stub logs to `/var/log/opencode-user-data.log`, ensures the SSM agent is installed and enabled early, ensures AWS CLI v2 is installed from the official installer to download the asset, downloads it with the Instance role's scoped asset read grant, verifies SHA-256, writes `/usr/local/sbin/opencode-bootstrap.sh` mode `0700`, and executes it. The bootstrap logs to `/var/log/opencode-bootstrap.log`. In Tailscale mode the rendered full `tailscale-setup.sh` is installed by the bootstrap at `/opt/opencode/bin/tailscale-setup.sh` mode `0750`; it is not a loader and fetches no script object from a bucket. `pnpm --filter @opencode-bazook/infra run render:tailscale-setup` remains available for offline inspection.

Because the asset URI is in `UserData` and the Instance sets `userDataCausesReplacement: true`, any change to rendered config, installed assets, or bootstrap content produces a new asset URI and replaces the Instance. There is no in-place sync path and no loader hash mechanism. The bootstrap installs an `EXIT` trap that signals CloudFormation `SUCCESS` only after full bootstrap completion and `FAILURE` on non-zero exit; the user-data stub also signals `FAILURE` best-effort for asset download or checksum errors once AWS CLI is available. Early failures rely on the 10-minute creation timeout. CloudFormation `SignalResource` carries only `SUCCESS` or `FAILURE`, not a custom failure reason, and a failed or timed-out signal rolls back and deletes the failed Instance; detailed logs on the deleted Instance are lost. Inspect failures through the Deployment error or CloudFormation events, and inspect logs on successful or still-running Instances in `/var/log/opencode-user-data.log`, `/var/log/opencode-bootstrap.log`, the MOTD, or through SSM Session Manager.

## SSH key pair

The stack-created EC2 key pair named `opencode-bazook-<deploymentId>-key` with type ED25519 and format PEM. There are no SSH context keys and no imported key support. The template contains only the public key material. EC2 stores the private key material in the service-managed Parameter Store SecureString parameter at `/ec2/keypair/<key-pair-id>`, exposed by CDK as `keyPair.privateKey`. Retrieve the key pair ID from `aws ec2 describe-key-pairs --key-names opencode-bazook-<deploymentId>-key`, then read `/ec2/keypair/<key-pair-id>` with `aws ssm get-parameter --with-decryption`.

The security group opens TCP 22 to IPv4 in both exposure modes; the key pair is required for SSH. On NAT placement there is no public IPv4 address, so direct internet SSH is unavailable despite the open rule; use SSM Session Manager. The Instance also has `AmazonSSMManagedInstanceCore`, and the user-data stub ensures the SSM agent is enabled early, so SSM Session Manager is available without SSH, a public address, or a bastion. IMDSv2 is required. The key pair is a stack resource; save the private key if you need SSH after destroying the stack.

## Snapshot policy

The DLM EBS snapshot lifecycle policy in a Deployment stack. It uses `EBS_SNAPSHOT_MANAGEMENT` targeting `VOLUME` resources tagged with `project=opencode-bazook`, `managed-by=cdk`, `deployment=<deploymentId>`, and `opencode-bazook-version=<BAZOOK_VERSION>`, matching the root EBS volume tags propagated from the Instance so each policy snapshots only its own Deployment's volume. Its schedule runs daily at 03:00 UTC with `copyTags` and retains snapshots for `backupRetentionDays` days (1 to 3650, default 30). It uses a dedicated DLM service role trusted by `dlm.amazonaws.com` with least-privilege EC2 snapshot, tag, describe, and delete actions.

The snapshot runs before the nightly S3 backup at 04:30 UTC. Both recovery layers are independent. DLM snapshots capture the whole root disk, including local backups and Tailscale node state; the S3 backup captures OpenCode SQLite state and non-secret config. Snapshots cost storage and are not exported. Destroying the stack removes the policy and stops new scheduled snapshots; existing snapshots are not deleted by stack destroy and need manual cleanup or another retention policy.

## VPC and subnet selection

The synth-time resolver that selects an existing network for the Instance without creating any VPC resources. It uses the AWS SDK EC2 client and requires AWS credentials at synthesis time. Selection order: explicit `subnetId` context, then the region default VPC, then the region's only VPC. Zero VPCs, multiple VPCs without a default when no `subnetId` is given, or no usable subnet fail with a clear error.

A candidate subnet must exist, be available, have an active IPv4 `0.0.0.0/0` route to an internet gateway (`igw-`) or NAT gateway (`nat-`), and be in an Availability Zone offering the configured `instanceType`. The effective route table is the explicitly associated table, else the VPC main table, else the single route table; an explicitly associated table with no egress does not fall back to the main table. Route `State` must be `active`; missing or non-active state is rejected, as are transit-gateway, instance, network-interface, peering, and other targets. IGW candidates are preferred over NAT candidates in both default-VPC and only-VPC discovery, with subnet ID as the deterministic tie-break; `exposure=caddy` accepts IGW only, while `exposure=tailscale` accepts either. Explicit `subnetId` pins use the same checks and exposure compatibility.

Effective per-subnet VPC Block Public Access state comes from the subnet's `BlockPublicAccessStates.InternetGatewayBlockMode`. IGW candidates reject `block-ingress` and `block-bidirectional`; `off` or missing state allows. NAT candidates resolve the route's NAT gateway with `DescribeNatGateways` and reject only a `block-bidirectional` gateway subnet; `block-ingress`, `off`, and missing state allow. Any failure to resolve the NAT gateway subnet's BPA state (a NAT gateway or gateway-subnet lookup error, or no matching NAT gateway or gateway subnet) counts as not cut off, including denied `DescribeNatGateways` on a shared VPC. The global BPA options/exclusions APIs are not called. The resolver returns the VPC ID, subnet ID, Availability Zone, and egress kind for imported VPC attributes. Everything is IPv4-only; IPv6 is not configured.

## Egress kind

Whether the selected subnet reaches the IPv4 internet through an internet gateway (`igw`) or a NAT gateway (`nat`). IGW placement gets the stack-managed Elastic IP and public IPv4 address; NAT placement has no public IPv4 address or Elastic IP, requires Tailscale exposure, and emits an empty `PublicIp` output while preserving all five outputs.

## OpenCode server

The long-running OpenCode process on the Instance. It owns sessions, configuration, provider credentials, and tool execution. It always binds to `127.0.0.1:49374`. Caddy or Tailscale Serve or Funnel reaches it over loopback. It runs as the `ubuntu` user under `opencode.service`, supervised by systemd, with provider credentials loaded from root-owned `/opt/opencode/secrets.env`.

## Workspace

The persistent directory on the Instance where repositories are cloned and agents run: `/home/ubuntu/workspace`, owned by `ubuntu`. Its canonical backup is the upstream git remotes. The stack does not back up the Workspace, and it does not survive Instance replacement.

## Client

A local TUI or web browser connecting to the OpenCode server. Clients do not own sessions. The OpenCode server does.

## Connector session

The active relationship in which a Client has presented credentials accepted by a Local connector and may invoke connector-backed operations. Losing or ending it returns the Client to the Connect gate.

_Avoid_: login, authenticated account

## Connect gate

The default Client screen shown when no Connector session exists. It presents Local connector setup, manual token and port entry, connection status, and replaces itself with the application once a Connector session is established.

## Local connector

The process on the operator's computer that gives the hosted frontend access to infrastructure operations. There is one Local connector per operator machine. It binds only to loopback and is reached only by the frontend, not by other local processes. It does not host OpenCode sessions.

## Deployment

One tracked attempt by the Local connector to synthesize and deploy its own CloudFormation stack through the AWS CDK Toolkit Library using the active AWS identity. Each Deployment owns one stack named `OpenCodeBazook-<deploymentId>`; the Local connector generates the Deployment id (a lowercase UUID) and exposes the stack name as `stackId`. Every deployment path, including manual CDK CLI use, requires `deploymentId` as a lowercase UUID. A Deployment moves from queued through running phases and ends succeeded or failed, and records Deployment events. Connector snapshots and summaries expose `status` and `phase` as API fields; the web UI derives one user-facing progress label and badge variant from them (for example `Ready` for a succeeded Deployment regardless of its retained final phase and `Creating your server` while deploying) instead of showing raw phase names in primary UI. Its `deploying` phase includes waiting for the Instance `CreationPolicy` signal (up to 10 minutes) and CloudFormation rollback on failure. The Local connector runs at most one Deployment or Deployment deletion at a time. Multiple Deployments may share an `instanceName`; the Deployment id namespaces each Deployment's stack and derived resource defaults. Destroying one Deployment's stack affects only that Deployment. Hostnames, Route 53 record names, and Tailscale hostnames must be unique per Deployment; uniqueness is operator-owned with no cross-stack validation and no DNS retain behavior. A failed create/rollback stack remains for diagnostics and manual cleanup or connector deletion, and does not block the next Deployment; existing manually deployed `OpenCodeBazook` stacks are untouched.

## Deployment deletion

The operation that deletes a Deployment's own CloudFormation stack and its stack-managed resources. Deletion is available only after a Deployment has ended succeeded or failed and only when no other Deployment or deletion is active; Client deletion requires typed confirmation. It is asynchronous: the Deployment remains visible with its [deletion state](#deployment-deletion-state) while deletion runs, a failed deletion can be retried, and a completed deletion leaves the Deployment list. Deletion removes only that Deployment's stack; retained resources that survive stack deletion, including the Backup bucket and its backups, EBS snapshots, the Secrets parameter, the Tailscale auth-key parameter, and Tailscale devices, remain.

## Deployment deletion state

The deletion lifecycle reported for a Deployment: `none` (deletion has not started), `deleting` (stack deletion is in progress), `deleted` (stack deletion completed; the Deployment leaves the list but remains readable by id while retained in [Deployment history](#deployment-history)), or `failed` (stack deletion failed with an error and can be retried).

## Deployment history

The recent Deployment records kept only in memory by the current Local connector process. History is bounded, evicts the oldest finished records first, and never evicts the active Deployment or a Deployment being deleted. It is not persisted and is cleared when the Local connector restarts, so Deployments from earlier connector runs are not rediscovered. Deleted Deployments leave the list but remain readable by id while retained in history.

## Deployment list

The default authenticated Client screen after the Connect gate. It shows recent Deployments newest first with a derived user-facing progress label, identity, timestamps, and deletion state, and provides actions to create a new Deployment, open Deployment details, and delete an eligible Deployment. Raw `status` and `phase` remain API concepts rather than primary UI labels. It shows live deleting status and failure errors with retry, and removes a Deployment from the list after deletion completes.

## Deployment details

The Client screen for one Deployment, reached from the Deployment list. It shows a derived user-facing progress label, live event progress, outputs or failure with friendly failure context, one-time password reveal state, and deletion state, with navigation back to the list or to the Deployment form. It offers Deployment deletion when the Deployment is eligible and shows deletion progress, timestamps, and errors.

## Deployment form

The ordered Client workflow that collects the inputs for one Deployment, validates them, and submits a single Deployment request. It never collects the OpenCode password; that is generated by the Instance on first boot. Read-only account permission preflight in the form is planned future work and not implemented.

## Deployment event

An ordered, timestamped progress message emitted during a Deployment and exposed to the authenticated frontend. It carries a sequence number, timestamp, level, and message, and never contains secret values.

## Provider credential

An API key or OAuth token used by the OpenCode server to call a model provider. Env-style provider credentials belong in the [Secrets parameter](#secrets-parameter) and are written to root-only `/opt/opencode/secrets.env`. They never belong in CDK context, the template, user data, the bootstrap asset, the Backup bucket, or logs. OpenCode-managed provider credentials may also live in the OpenCode database and are treated as secrets in S3 backups.

## Bootstrap readiness

The state in which an Instance has completed first-boot setup: required packages and tools installed, secrets fetched, OpenCode healthy on loopback, exposure configured, and scheduled backups enabled. A Deployment remains in progress until Bootstrap readiness is reached within the 10-minute CreationPolicy timeout; failure or timeout rolls back and deletes the failed Instance and fails the Deployment. External reachability of `OpenCodeUrl` is not required.

## One-time password reveal

The single presentation of a newly generated OpenCode password to the Client after a successful Deployment. It applies only when the Secrets parameter was absent before deploy; an existing parameter is not revealed. The Local connector holds the password only in memory and consumes it atomically on reveal, so concurrent requests succeed at most once. Reloading before reveal still allows it; after reveal or connector restart it is not offered again. The password never enters Deployment snapshots, summaries, events, logs, URLs, browser storage, or persisted state. The Secrets parameter, SSH/SSM Session Manager, and MOTD remain the break-glass sources.
