# Architecture

The deployment runs one OpenCode server on one AWS Lightsail Instance in a single `OpenCodeLightsail` stack. Lightsail supplies the static IP and snapshots. The stack owns the instance, its static IP, the optional Route 53 record, the five stack outputs, and a private retained Lightsail bucket. The bucket holds secrets, backups, and the Tailscale objects. The Tailscale objects are the deployment-uploaded setup script and the auth key.

With `exposure=caddy`, which is the default, Caddy is the only public entry point. The optional Route 53 record exists in Caddy mode with `route53` DNS only. With the optional `exposure=tailscale`, Caddy is not installed and inbound public TCP is limited to SSH 22. Tailscale Serve proxies the same loopback OpenCode server over tailnet-only HTTPS. Explicit Tailscale Funnel proxies it over public HTTPS.

Caddy exposure creates no Lambda functions, IAM roles, custom resources, SSM parameters, or KMS resources. Tailscale exposure adds a deployment trigger. The trigger reads the operator-managed Parameter Store SecureString auth key and creates an ephemeral Lightsail bucket access key for explicit S3 credentials. It uploads the auth key object first and the rendered setup script second. It deletes the access key in a `finally` block.

## Deployment shape

The CDK stack resolves the target account from `CDK_DEFAULT_ACCOUNT` and the region from `CDK_DEFAULT_REGION`. The region defaults to `eu-west-2`. `exposure` defaults to `caddy`. OpenCode binds only to `127.0.0.1:49374` in both modes.

### Caddy default tree

```text
OpenCodeLightsail stack (exposure=caddy, default)
├── Lightsail Instance (Ubuntu 24.04, medium_3_0)
│   ├── static IP attached
│   ├── inbound TCP 22, 80, 443 from IPv4 and IPv6
│   ├── daily AutoSnapshot at 03:00 UTC
│   └── user data: POSIX-sh wrapper -> bash bootstrap.sh
│       ├── 2G /swapfile enabled and persisted in /etc/fstab
│       ├── baseline toolchain, Docker Engine, GitHub CLI, Node 24, pnpm 11.24.0, AWS CLI v2
│       ├── Caddy from the official package repository
│       ├── OpenCode installed as ubuntu at the pinned version
│       ├── Workspace /home/ubuntu/workspace owned by ubuntu
│       ├── systemd units: opencode-secrets.service, opencode.service, caddy.service
│       ├── nightly backup job: SQLite .backup and non-secret config to bucket backups/
│       ├── cron: /etc/cron.d/opencode-backup at 04:30 UTC
│       └── login MOTD: /etc/update-motd.d/99-opencode-lightsail (Caddy variant)
├── Lightsail Bucket (small_1_0, private, name defaults to opencode-lightsail-<account>)
│   ├── ResourcesReceivingAccess: [instance.instanceName]
│   ├── DeletionPolicy: Retain, UpdateReplacePolicy: Retain
│   ├── DependsOn: instance
│   ├── secrets.env
│   └── backups/opencode-db-*.db, backups/opencode-config-*.tar.gz
├── Route 53 A record (optional, only when dnsMode=route53)
└── outputs: PublicIp, Hostname, InstanceName, OpenCodeUrl, BucketName
```

### Tailscale exposure tree

```text
OpenCodeLightsail stack (exposure=tailscale)
├── Lightsail Instance (Ubuntu 24.04, same bundle; inbound TCP 22 only)
│   ├── static IP attached
│   ├── inbound TCP 22 from IPv4 and IPv6; no public TCP 80 or 443
│   ├── daily AutoSnapshot at 03:00 UTC
│   └── user data: POSIX-sh wrapper -> bash bootstrap-tailscale.sh
│       ├── shared swap, toolchain, Docker, GitHub CLI, AWS CLI, Node 24, pnpm, OpenCode, workspace
│       ├── no Caddy repository, package, validation, unit, or Caddyfile
│       ├── systemd units: opencode-secrets.service, opencode.service; tailscaled.service from the official package
│       ├── /opt/opencode/bin/tailscale-setup.sh (mode 0750; loader for the bucket-hosted script)
│       ├── /opt/opencode/tailscale-serve.state (root 0600, written only by apply, absent initially)
│       ├── owned Serve/Funnel handler -> http://127.0.0.1:49374 (registered only by apply)
│       ├── cron: /etc/cron.d/opencode-backup at 04:30 UTC (enabled before Tailscale apply)
│       └── login MOTD: /etc/update-motd.d/99-opencode-lightsail (Tailscale variant)
├── Lightsail Bucket (same private retained bucket)
│   ├── ResourcesReceivingAccess: [instance.instanceName]
│   ├── secrets.env, backups/*
│   ├── deployment-uploaded tailscale/<InstanceName>/auth-key (from Parameter Store; removed after verified enrollment)
│   └── deployment-uploaded tailscale/<InstanceName>/tailscale-setup.sh (SHA-256 verified; never automatically deleted)
├── Tailscale deployment trigger (depends on Bucket)
│   ├── Node.js 26 Lambda asset (120s Lambda and trigger timeout): generated handler.mjs (types stripped at synth from checked-in TypeScript), index.mjs ESM entry wrapper (checked-in asset), and generated config.json with rendered script, auth-key object, parameter name, and public upload config; no .ts files; S3 uploads use bounded exponential backoff (~42s total retry budget) for new-key propagation and transient errors
│   ├── IAM role: ssm:GetParameter only the configured parameter ARN; lightsail:CreateBucketAccessKey and lightsail:DeleteBucketAccessKey only on the exact bucket ARN via CloudFormation BucketArn; no s3:PutObject or bucket policy
│   ├── Ephemeral Lightsail bucket access key created and deleted in finally; secret never logged; max two access keys per bucket
│   ├── no kms:Decrypt statement, customer-managed KMS key, or KMS resource; default AWS-managed aws/ssm key handles decryption through GetParameter
│   └── CDK Trigger Custom::Trigger (RequestResponse; SecureString or upload failure fails deployment)
├── no Route 53 record (dnsMode must be manual; route53 is rejected)
└── outputs: PublicIp, Hostname, InstanceName, OpenCodeUrl, BucketName
```

The bucket is private with explicit `AccessRules`. It allows no public access and no public overrides. It uses bundle `small_1_0`. It takes its access declaration from the instance through `ResourcesReceivingAccess: [instance.instanceName]`. It depends on the instance. It is retained on stack deletion or replacement. The bucket name defaults to `opencode-lightsail-<account>` and is independent of `instanceName`. The stack has no termination protection, so a fresh `pnpm deploy` creates the instance and bucket in one pass. `fetch-secrets.sh` retries until the bucket and access appear.

In Caddy mode the stack emits five outputs. `PublicIp` is the static IP. `BucketName` is the bucket name. `Hostname` is the configured `hostname`. `InstanceName` is the instance name. `OpenCodeUrl` is `https://<hostname>` in `auto` and `http://<PublicIp>` in `http`. In Tailscale mode the stack emits the same five outputs. `Hostname` is `tailscaleHostname`. `OpenCodeUrl` is `https://<tailscaleHostname>`, plus `:port` when `tailscaleHttpsPort` is not 443. `PublicIp` remains the SSH and manual-DNS target. Before `tailscale-setup.sh apply`, Tailscale outputs describe the intended endpoint. The handler is not registered yet.

`pnpm destroy` removes the instance, static IP, DNS record, and AutoSnapshots. The retained bucket stays behind. It keeps `secrets.env`, database and config backups, and any remaining `tailscale/<InstanceName>/auth-key` or `tailscale/<InstanceName>/tailscale-setup.sh` object. Stack destroy does not delete the Tailscale node or bucket objects. `tailscale-setup.sh` removes only the auth key object after successful enrollment and verification. It never removes the setup script object.

Redeploying with an existing retained or prior bucket requires importing it into the new stack. Use `pnpm cdk deploy --import-existing-resources --profile <profile>`. Use `pnpm cdk import` only when the stack already exists. Import does not validate property values. Follow import with a deploy and drift check.

The bucket declares access for the instance, so CloudFormation grants access as it creates the resources. `fetch-secrets.sh` still retries while the bucket and access propagate. A same-name replacement instance likely does not re-apply bucket access automatically. The operator grants access promptly with `aws lightsail set-resource-access-for-bucket --bucket-name <BucketName> --resource-name <InstanceName> --access allow --region <region>`. `fetch-secrets.sh`, the Tailscale setup loader, and the downloaded `tailscale-setup.sh` each retry access-denied conditions while access propagates. The Tailscale loader and script print this grant command on timeout. The bucket retains secrets and OpenCode database and config backups. The Workspace and AutoSnapshots do not survive replacement. See `docs/runbook.md`.

## Configuration and user-data synthesis

`CONFIG_CONTEXT_KEYS` in `lib/config/constants.ts` is the exact CDK context boundary read by `loadConfig`. Tailscale support adds five keys. The keys are `exposure`, `tailscaleHostname`, `tailscaleAccess`, `tailscaleHttpsPort`, and optional `tailscaleAuthKeyParameterName`. No auth-key value context key exists. Unknown keys such as `tailscaleAuthKey` are never read. They never reach resolved config or templates. `loadConfig` reads only `CONFIG_CONTEXT_KEYS`. It applies defaults and validation. It reports every issue together.

- `exposure` is `caddy` by default or `tailscale`.
- `tailscaleHostname` is optional in schema and required when `exposure=tailscale`. It must be exactly `<single-device-label>.<single-tailnet-label>.ts.net` with lowercase DNS labels and no scheme or trailing dot. It is validated and ignored under `caddy`.
- `tailscaleAccess` is `serve` by default or `funnel`. `funnel` is rejected under `exposure=caddy`. `serve` is accepted and ignored under `caddy`.
- `tailscaleHttpsPort` is `443` by default, `8443`, or `10000`. It accepts an integer or an all-digit string and narrows to those literals. It is ignored under `caddy`.
- `tailscaleAuthKeyParameterName` is an optional Parameter Store parameter name or path override. It holds the public name only, never the secret value. It must be a valid name or path of letters, digits, `.`, `_`, `-`, and `/`, at most 1011 characters, with no empty, `.`, or `..` segments. It defaults to `/opencode-lightsail/<instanceName>/tailscale-auth-key`. It is validated in every mode. Valid values are ignored under `caddy`.
- Cross-field rules: Tailscale requires `tailscaleHostname`, rejects `dnsMode=route53`, and rejects `tlsMode=http`. `hostname` and `recordName` remain validated in every mode but Tailscale outputs and assets do not use them. `tlsMode=auto` is accepted and unused under Tailscale.
- Resolved config always carries `exposure`. Under `caddy` it carries `tailscale` explicitly as `undefined`. Under `tailscale` it carries `tailscale` as `{ hostname, access, httpsPort, authKeyParameterName, authKeyObject, setupScriptObject }`. `authKeyParameterName` is the resolved Parameter Store name or path. `authKeyObject` is `tailscale/<instanceName>/auth-key`. `setupScriptObject` is `tailscale/<instanceName>/tailscale-setup.sh`.

`lib/stack/constants.ts` maps exposure to explicit inbound firewall ports. Caddy opens TCP 22, 80, and 443. Tailscale opens TCP 22 only. `lib/stack/stack.ts` creates the Route 53 record only when `exposure=caddy` and `dnsMode=route53`. Tailscale adds only the trigger workflow. It adds no SSM parameter or KMS key resources.

`UserDataValues` carries only `hostname`, `bucketName`, `region`, `opencodeVersion`, `backupRetentionDays`, `tlsMode`, `exposure`, and public `tailscale` fields. No secret is accepted or embedded in context, template, or user data. The token table resolves Tailscale values only from that public config and deployment constants. The values are the Tailscale hostname, access, HTTPS port, per-instance auth-key and setup-script object keys, the SHA-256 digest of the rendered setup script, and deployment script, state, and lock paths. Lazy substitution means Caddy rendering never resolves Tailscale tokens. Caddy rendering stays byte-for-byte identical.

The file manifest tags Caddy-specific `motd` and `Caddyfile` entries with `exposures: ["caddy"]`. It adds `tailscale-setup-wrapper.sh` with `exposures: ["tailscale"]`, installed as `/opt/opencode/bin/tailscale-setup.sh` with mode `0750`. It adds `motd-tailscale.sh` with mode `0755` and `exposures: ["tailscale"]`. The stack never renders the full `assets/tailscale-setup.sh` into user data.

`renderTailscaleSetupScript` renders that script with the same config at synthesis time. `pnpm render:tailscale-setup` exposes it for offline inspection. The Tailscale-only deployment trigger runs after the bucket exists. It reads the SecureString parameter with decryption. It uploads the auth key object to `tailscale/<InstanceName>/auth-key` first. It then uploads that exact setup script text to `tailscale/<InstanceName>/tailscale-setup.sh`.

The trigger packages a Node.js 26 Lambda asset at synthesis. The asset contains only plain ESM JavaScript and JSON. The trigger strips types from the checked-in erasable TypeScript `assets/tailscale-setup-upload-handler.ts` with `node:module` `stripTypeScriptTypes` in `strip` mode into generated `handler.mjs`. It copies the checked-in ESM `assets/tailscale-setup-upload-wrapper.mjs` as `index.mjs`. It generates `config.json`. The package contains no `.ts` files. `strip` mode fails synthesis fast on non-erasable TypeScript such as enums, namespaces, and parameter properties.

`index.mjs` reads sibling generated `config.json`. It resolves `@aws-sdk/client-s3`, `@aws-sdk/client-ssm`, and `@aws-sdk/client-lightsail` from the Lambda runtime `NODE_PATH` via `createRequire`. It imports `createHandler` from `./handler.mjs` and exports `index.handler`. The handler source still imports installed SDK types only for `pnpm typecheck`. `config.json` contains only public config including the parameter name. It also holds a fingerprint of the rendered script, rendered user data, and resolved config.

A change to the handler source, rendered script, public config, parameter name, or rendered UserData changes the asset hash. It creates a new Lambda version that re-runs the trigger. The trigger uploads the current Parameter Store value and the matching script and auth key. A change to only the Parameter Store value does not change the fingerprint or asset. It does not re-run the trigger. This is accepted design. The next actual trigger reads the latest value.

The trigger handler role can only call `ssm:GetParameter` on the configured parameter ARN. It can only call `lightsail:CreateBucketAccessKey` and `lightsail:DeleteBucketAccessKey` on the exact bucket ARN resolved by CloudFormation `BucketArn`. Lightsail bucket ARNs end in a bucket UUID, not the bucket name. The role has no `s3:PutObject` permission and no bucket policy. It has no `kms:Decrypt` statement. The stack creates no customer-managed KMS key resource. SecureString decryption uses the default AWS-managed `aws/ssm` key. That key grants decryption to IAM principals in the account through `GetParameter`. A parameter that uses a customer-managed KMS key is unsupported.

Before creating the access key, the handler reads the parameter first. Missing or unreadable parameters fail fast without creating a credential. The handler constructs the S3 client with the ephemeral key's explicit credentials. It uploads the auth key object first and the setup script second. It always attempts to delete the access key in `finally`. It logs no script body or secrets including the secret access key. It may log only safe metadata such as `accessKeyId` and bucket name.

A missing or unreadable parameter, a credential failure, or an upload failure fails stack deployment with an actionable message. If cleanup of the ephemeral key fails after a successful upload, deployment fails with a manual `aws lightsail delete-bucket-access-key` command. Lightsail buckets allow at most two access keys. If cleanup fails after an upload failure, the handler logs the cleanup failure without masking the upload error.

`renderUserData` selects `bootstrap.sh` or `bootstrap-tailscale.sh`. It filters manifest entries by exposure. It wraps the bash script for the `#!/bin/sh` prefix that Lightsail prepends. Caddy output remains unchanged and uses the legacy gzip+base64 stub. `compressUserData` and tests enforce both UserData limits for every exposure and for maximum-length instance names. The raw UTF-8 UserData limit is 12 KiB. The outer CloudFormation base64 UserData limit is 16 KiB, matching the Lightsail launch-script limit.

## Request path and trust boundaries

### Caddy default

A browser or local TUI connects to the public hostname on TCP 443. DNS resolves the hostname to the static IP. Caddy terminates TLS. It obtains and renews Let's Encrypt certificates with HTTP-01. It redirects HTTP to HTTPS. It reverse-proxies requests to `127.0.0.1:49374`, including WebSockets and SSE streams.

OpenCode binds only to loopback. Caddy adds no authentication layer. OpenCode owns web authentication and pairing. The public network can reach only SSH and Caddy. The bucket and OpenCode server are not public. Caddy needs public TCP 80 and 443 and a DNS A record that points at `PublicIp`. `tlsMode=http` is a Caddy-only plain-HTTP testing mode.

### Tailscale Serve

`exposure=tailscale` with `tailscaleAccess=serve` exposes OpenCode through Tailscale Serve. A client on the tailnet resolves `tailscaleHostname` via MagicDNS. It connects over HTTPS to the tagged node on `tailscaleHttpsPort`, which defaults to 443. Tailscale terminates TLS with a Tailscale HTTPS certificate for that FQDN. It forwards the handler's traffic to `http://127.0.0.1:49374`. OpenCode's bind and loopback-only posture do not change.

Access requires a matching tailnet ACL or grant. The grant lets the source device or user reach `tag:opencode-lightsail` on the configured port. This is in addition to OpenCode's own password and pairing authentication. Serve does not pass Tailscale identity into OpenCode and does not replace OpenCode auth. The Lightsail firewall opens only inbound TCP 22. Serve traffic traverses the Tailscale tunnel over direct connectivity or a Tailscale relay. Public TCP 80 and 443 are neither required nor open. `PublicIp` remains the SSH target. `Hostname` and `OpenCodeUrl` describe the Tailscale endpoint once `apply` registers the handler.

Tailscale Serve requires MagicDNS and HTTPS Certificates enabled for the tailnet. `tailscale-setup.sh` verifies node identity, tags, MagicDNS suffix, and that `CertDomains` covers `tailscaleHostname` before registering Serve. The deployment uses no Caddyfile, Caddy certificate, Let's Encrypt HTTP-01 challenge, Route 53 record, or managed DNS record. `dnsMode` must be `manual`. `tlsMode=http` is rejected. `tlsMode=auto` is accepted but unused. Config validates `hostname` and `recordName` but Tailscale outputs and assets ignore them.

### Tailscale Funnel

`tailscaleAccess=funnel` registers the same loopback target as a Tailscale Funnel handler. Tailscale exposes it publicly at `https://<tailscaleHostname>`, plus `:port` for 8443 or 10000. It does this through Tailscale's public ingress over the node's outbound Tailscale connection. Lightsail inbound TCP remains 22 only. The static IP still serves only SSH. The public Tailscale Funnel DNS name and Tailscale HTTPS certificate require MagicDNS and HTTPS Certificates enabled. Funnel specifically requires tailnet admin enablement and the `funnel` node attribute in tailnet policy. `--yes` suppresses local CLI prompts only and cannot grant admin approval. `apply` fails without recording state if `AllowFunnel` does not become true.

Funnel has no tailnet network gate. Anyone with the URL can reach the OpenCode server. Only OpenCode's authentication protects it. Funnel is therefore a deliberate public exposure. Tailscale advises against Funnel for sensitive data. Tailnet grants control Serve access. They do not make a Funnel handler private.

## First boot and secrets

Lightsail prepends its own `#!/bin/sh` prefix to user data. The rendered user data uses a POSIX wrapper that launches the bash bootstrap. The wrapper contract lives in `lib/user-data/`. Both exposure modes share the baseline. The baseline includes swap, the toolchain, Docker, GitHub CLI, AWS CLI, Node 24 and pnpm, OpenCode installation and version verification, the workspace, managed-service configuration, the health check, helper scripts, and the backup cron.

### Caddy default first boot

With the default `exposure=caddy`, `bootstrap.sh` does the following:

1. Logs to `/var/log/opencode-bootstrap.log`. The same log is visible in the instance console output.
2. Configures a persistent 2G `/swapfile`. It uses a `dd` fallback when `fallocate` is unavailable. It enables the swap file with `swapon` and `/etc/fstab`.
3. Installs `ca-certificates`, `curl`, `unzip`, and `openssl`. It then installs the baseline toolchain: `git`, `build-essential`, `python3`, `jq`, `ripgrep`, `libstdc++6`, and `libgcc-s1`. It also installs `sqlite3` and `cron` for nightly backups. It adds official package repositories for Caddy, Docker Engine with the Compose plugin, and the `gh` GitHub CLI. It enables `docker.service` and adds `ubuntu` to the `docker` group. `tmux` is not installed.
4. Installs Caddy from the official Caddy package repository. This includes the Cloudsmith GPG key and apt source. It keeps the package from running its default site until the configured Caddyfile is in place.
5. Installs AWS CLI v2 from the official installer when `aws` is missing.
6. Installs Node.js 24 from NodeSource and pnpm 11.24.0 globally.
7. Creates `/opt/opencode`, `/opt/opencode/bin`, the root-owned backup directory `/opt/opencode/backups` with mode `0700`, the root-owned `/var/log/opencode-backup.log` with mode `0640`, and the persistent Workspace `/home/ubuntu/workspace` owned by `ubuntu:ubuntu`. It preconfigures no repositories, GitHub credentials, or Git commit identity.
8. Installs OpenCode from the official installer at `https://opencode.ai/v2/install` as `ubuntu`. It pins the version with `--version <opencodeVersion> --no-modify-path`. The binary is `/home/ubuntu/.opencode/bin/opencode`. The bootstrap verifies the installed version. It adds `~/.opencode/bin` to the `ubuntu` user `PATH` in `.profile` and `.bashrc`.
9. Writes the helper scripts under `/opt/opencode/bin/`. It writes the systemd units under `/etc/systemd/system/`. It writes `/etc/caddy/Caddyfile` for the configured `tlsMode`, `/etc/cron.d/opencode-backup`, and the Caddy login MOTD at `/etc/update-motd.d/99-opencode-lightsail`. The manifest in `lib/user-data/manifest.ts` defines the targets and modes. The MOTD renders the OpenCode URL. It reads `OPENCODE_PASSWORD` from `/opt/opencode/secrets.env` as root at login. It reports the live OpenCode version and uses the pinned version as fallback. It shows `opencode.service` and `caddy.service` status. It prints pairing and TUI commands.
10. Validates the Caddyfile with `caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`. It reloads systemd, enables the OpenCode units, and starts `opencode-secrets.service`.
11. Reads `OPENCODE_PASSWORD` from `/opt/opencode/secrets.env`. It initializes the managed service configuration as `ubuntu` with `opencode service set hostname 127.0.0.1`, `opencode service set port 49374`, and `opencode service set password <fetched password>`. The password is never logged.
12. Starts or restarts `opencode.service`. It polls `http://127.0.0.1:49374/api/info` with Basic auth `opencode:<password>` until the endpoint is healthy. It logs the unit status and recent journal lines. It fails bootstrap if health never passes.
13. After OpenCode is healthy, enables `caddy.service` and starts or reloads it. Caddy binds public TCP 80 and 443 for `hostname`. OpenCode remains bound to `127.0.0.1:49374`.
14. Enables and restarts `cron.service` so `/etc/cron.d/opencode-backup` loads the nightly backup schedule.

### Secrets fetch in both modes

`opencode-secrets.service` is a `Type=oneshot` unit with `RemainAfterExit=yes`, ordered after `network-online.target`. It runs `fetch-secrets.sh`. Tailscale exposure does not change this script. The script does the following:

- Retries `aws s3api head-bucket` for up to 10 minutes with 40 attempts, 15 seconds apart, while the bucket becomes reachable.
- After the bucket is visible, retries `head-object` and object copies on `AccessDenied`, `403`, or Forbidden while bucket access propagates.
- Downloads `s3://<BucketName>/secrets.env` to `/opt/opencode/secrets.env` when the object exists. Reboots and replacement instances reuse the same `OPENCODE_PASSWORD` through this path.
- When the object is absent with a 404 response, generates `OPENCODE_PASSWORD=$(openssl rand -hex 32)`, writes `/opt/opencode/secrets.env`, and uploads it to the bucket. It never overwrites an existing bucket object.
- Fails on any error other than a missing object and enforces mode `0600` on the local secrets file.

As noted above, the bucket declares `ResourcesReceivingAccess: [instance.instanceName]` and CloudFormation grants access as it creates the resources. `fetch-secrets.sh` still retries while the bucket and access propagate. If access is not yet applied after a first-boot timeout, grant it manually with the Lightsail command and recover or replace the instance as documented in `docs/runbook.md`. Tailscale setup script fetching by the loader and auth key fetching by the downloaded setup script are separate from `fetch-secrets.sh`. Neither ever writes to `secrets.env`. `fetch-secrets.sh` remains Tailscale-free.

### Tailscale mode first boot and apply order

With `exposure=tailscale`, `bootstrap-tailscale.sh` installs the same baseline, OpenCode, workspace, helper files, service configuration, and backup cron. It omits Caddy repository, install, validation, and start. It installs the Tailscale MOTD instead of the Caddy MOTD. It logs start and completion with `host=<tailscaleHostname>`. After the OpenCode health check passes it does the following:

1. Enables and restarts `cron.service` first so nightly backups survive a Tailscale failure.
2. Runs `/opt/opencode/bin/tailscale-setup.sh apply`. This file is the root-owned loader.
3. On `apply` failure, prints `systemctl status tailscaled.service` and recent `journalctl -u tailscaled.service` output. It logs failure and exits non-zero. It logs completion only after `apply` succeeds.

The installed `/opt/opencode/bin/tailscale-setup.sh` is a small loader. It downloads `s3://<BucketName>/tailscale/<InstanceName>/tailscale-setup.sh` to a fresh root-only temporary directory. The directory uses `mktemp -d`, mode `0700`, and `umask 077`. The loader verifies the script's SHA-256 against the deployment token. It executes the script with the original arguments. It removes the temporary copy via an EXIT trap. It never caches the script. A missing object returns 404 and is retried 20 times at 15-second intervals, about five minutes, while the deployment trigger uploads it. It then fails with the exact render and upload commands. `AccessDenied` retries 40 times at 15-second intervals. A hash mismatch fails immediately without executing a stale or wrong-context script.

The downloaded `tailscale-setup.sh` owns enrollment and Serve or Funnel configuration. Its `apply` and `remove` require root. They acquire an exclusive non-blocking `flock` on `/run/opencode-tailscale.lock` and hold it through cleanup. `status` is read-only and unlocked but still uses the loader. A concurrent mutating command fails with `another tailscale-setup command is running; wait for it to finish`. `apply` refuses if an existing state file is malformed, not root-owned or regular, or does not match the desired hostname, hostport, port, access, and target. It prints state and live Serve status without mutation.

On a fresh deployment, the operator creates the Parameter Store SecureString before deploying. The deployment trigger runs after the bucket exists. It reads the SecureString with decryption first. It creates an ephemeral Lightsail bucket access key. It uses that key's explicit credentials to upload the auth key object first and then the setup script object. It always attempts to delete the ephemeral key in `finally`. Both uploads use shared bounded exponential backoff with small jitter for newly created Lightsail access key propagation and transient errors. The `InvalidAccessKeyId` error signals propagation. The total retry budget is about 42 seconds. The network and 5xx errors are also retried. `AccessDenied`, `SignatureDoesNotMatch`, `NoSuchBucket`, and `PermanentRedirect` fail immediately. The Lambda and trigger timeout is 120 seconds to cover retries plus cleanup. A missing or unreadable parameter fails before any key is created. A credential, upload, or post-upload cleanup failure fails the deployment with an actionable message while logging no secret including the ephemeral secret access key. If cleanup fails, the trigger logs a manual `aws lightsail delete-bucket-access-key` command. The loader may briefly see a missing setup-script object while the stack deploy finishes. It retries 404 up to about five minutes. Once both objects exist, first-boot `apply` enrolls, verifies the node, configures Serve or Funnel, and removes the bucket auth key object. Fresh deployments need no manual S3 upload or SSH `apply` step. If enrollment, verification, Serve or Funnel configuration, or the trigger fails before cleanup, the auth key object stays in place. The MOTD prints `Tailscale Serve not configured` with recovery instructions and no URL. The trigger fingerprint excludes the Parameter Store value, so changing only the value does not re-run the trigger. Update the key object directly or change a trigger input such as `tailscaleAuthKeyParameterName` before redeploying, then run `apply --reauth`. The standalone `pnpm render:tailscale-setup` command remains available for offline inspection and is not required for deployment.

### Auth key object lifecycle

- **Path.** The per-instance object key is `tailscale/<InstanceName>/auth-key` under the private retained bucket. `tailscaleAuthKeyObject(instanceName)` derives it. Deployments that share the default account-scoped bucket with different `instanceName` values do not collide.
- **Creation and parameter contract.** The operator creates a tagged `tag:opencode-lightsail`, preauthorized, non-ephemeral Tailscale key. A single-use key with short expiry is preferred. The operator stores it in an operator-managed Parameter Store SecureString named by `tailscaleAuthKeyParameterName`. The default is `/opencode-lightsail/<InstanceName>/tailscale-auth-key`. The secret value is never accepted through CDK context, template, user data, environment, or the handler asset or config. The deployment trigger reads the SecureString with `WithDecryption: true` and uploads it to `tailscale/<InstanceName>/auth-key` first, then uploads the setup script second. See [Tailscale mode first boot and apply order](#tailscale-mode-first-boot-and-apply-order) for upload order, retries, and failure handling. A missing, empty, non-SecureString, or unreadable parameter fails the deployment fast with an actionable message that names the parameter and without key material in logs. This includes KMS decrypt failures and an unsupported customer-managed KMS key. No OAuth client enrollment, Headscale, or custom login server is supported.
- **Fetch.** The script fetches the key only when `--reauth` is supplied or the node's `BackendState` is not `Running`. A `Running` node without `--reauth` skips the auth key object and only verifies identity and state. The loader still fetches and hash-verifies the setup script on every invocation. `aws s3api head-object` distinguishes three cases. A 404 fails immediately with the object URI, upload command, and `apply` instruction. Access denied retries 40 times at 15-second intervals, then fails with the manual `set-resource-access-for-bucket` grant command. Other errors fail immediately. The setup script never reads or modifies Parameter Store.
- **Temporary handling.** A root-only temp directory uses `mktemp -d /run/opencode-tailscale.XXXXXX`, mode `0700`, created under `umask 077`. Staging and key files have mode `0600`. The script runs `aws s3 cp` into the staging file and strips CR and LF into the final key file. It passes the key file path as `tailscale up --auth-key="file:<path>"` with `--hostname=<short-name>`, `--advertise-tags="tag:opencode-lightsail"`, and `--timeout=60s`. It adds `--force-reauth` only for `apply --reauth`. An EXIT trap shreds temp files with `shred -u` when available and removes the temp directory. Key material is never logged or put in command-line arguments. It is never written to `secrets.env`, CDK context, CloudFormation template, user data, outputs, MOTD, or backups.
- **Cleanup and rotation.** When `apply` enrolls or re-authenticates with `--reauth`, it removes only the bucket auth key object with `aws s3 rm "s3://$B/$K" --region "$R"`. It does this after enrollment succeeds, the node is verified Running with the expected identity, tag, hostname, and DNS, and Serve or Funnel configuration succeeds. On any failure the object is left in place. It never deletes the setup script object. A `Running` node without `--reauth` does not consume or delete a newly uploaded key. A deletion failure is reported as a warning with the object URI for manual cleanup. The setup script never touches Parameter Store. To rotate, update the Parameter Store SecureString. Changing only the value does not re-run the trigger. Either overwrite the bucket auth-key object manually or change a trigger input such as `tailscaleAuthKeyParameterName` and redeploy. Then run `apply --reauth` and revoke the old key in the Tailscale admin console. Deleting the auth key does not deauthorize an existing node. Delete the Tailscale device in the admin console to revoke node access. Stack destroy does not delete the node or Parameter Store parameter.

### Tailscale setup script object lifecycle

- **Path.** The per-instance object key is `tailscale/<InstanceName>/tailscale-setup.sh` under the private retained bucket. `tailscaleSetupScriptObject(instanceName)` derives it, and it is disjoint from auth-key paths.
- **Creation.** The stack renders `assets/tailscale-setup.sh` at synthesis time with the same CDK account, region, and context as the deploy. See [Tailscale mode first boot and apply order](#tailscale-mode-first-boot-and-apply-order) for the deployment trigger upload order, retries, and failure handling. The rendered script contains only public deployment configuration: bucket, region, hostnames, ports, paths, and auth-key object path. It embeds no secret. The loader's expected SHA-256 is derived at synthesis time from the same rendered script and embedded in user data. The trigger handler asset `config.json` carries a fingerprint of the rendered script, rendered user data, and resolved config including `authKeyParameterName`. Changes to the setup script, handler source, loader or assets, parameter-name override, public configuration, or rendered UserData change the asset hash. They create a new Lambda version and re-execute the trigger using the current Parameter Store value. Changing only the Parameter Store value does not change the fingerprint and does not re-run the trigger. This is accepted design. The next actual trigger reads the latest value. `pnpm render:tailscale-setup` stays available for offline inspection but is not required for deployment.
- **Fetch.** The loader downloads to a fresh root-only `mktemp -d` directory on every `apply`, `remove`, or `status` invocation. The directory has mode `0700` under `umask 077`. The loader verifies the local copy's SHA-256 and executes it with the original arguments. It deletes the temporary directory on exit. There is no persistent cache, so stale-script and concurrent-update races are avoided. A mismatched object is never executed. `aws s3 cp` distinguishes three cases. A 404 retries 20 times at 15-second intervals, about five minutes, while deployment uploads the object, then fails with the exact render and upload commands. Access denied retries 40 times at 15-second intervals, then prints the manual `set-resource-access-for-bucket` grant command. Other errors fail immediately. A hash mismatch fails immediately with the upload instructions.
- **Cleanup and rotation.** The loader never deletes the bucket object. The setup script never deletes it. The trigger never deletes it either. Changing the rendered script, loader or public configuration, or deployment context changes the rendered script, expected SHA-256, or object path. It re-runs the trigger on deployment to overwrite the matching object. CloudFormation applies `UserData` and `Networking.Ports` changes to `AWS::Lightsail::Instance` in place. It does not replace the instance or rerun bootstrap. An existing instance keeps its old rendered loader and bootstrap files and its old SHA-256 expectation until an operator syncs the newly rendered files or intentionally replaces the instance. Changing `instanceName` derives a new object path and intentionally replaces the instance. Keep the object while the deployment is active or may be replaced. Delete it manually alongside any remaining auth key object when rolling back or decommissioning.

### Node verification and HTTPS preflight

After enrollment, or immediately for a `Running` node without `--reauth`, `tailscale-setup.sh` verifies all of:

- `BackendState == Running`.
- `Self.DNSName` with trailing dot stripped equals `tailscaleHostname`.
- `Self.Tags` contains `tag:opencode-lightsail`.
- `CurrentTailnet.MagicDNSSuffix` normalized equals the configured tailnet suffix. If `MagicDNSEnabled` is present it must be true. A missing field is tolerated for version compatibility.
- At least one `.CertDomains` entry covers `tailscaleHostname`. An exact hostname matches. A wildcard `*.` matches exactly one leading device label. A label-boundary suffix match is allowed. Raw string suffix matches are rejected. Missing coverage fails with instructions to enable MagicDNS and HTTPS Certificates before Serve or Funnel registration.

On identity, DNS, or tag mismatch, the script prints observed DNS name, suffix, and tags. It prints instructions to delete or deauthorize the conflicting device in the admin console or to re-enroll with a new tagged key via `apply --reauth`. It never proceeds to Serve or Funnel. Duplicate MagicDNS names after replacement fail here. Delete the old device first or choose a new `tailscaleHostname`. Enrollment waits up to 60 seconds for `Running` or `NeedsLogin` after enabling `tailscaled.service`. It waits up to 120 seconds for `Running` with a non-empty DNS name after `tailscale up`.

### Serve and Funnel ownership and no-reset rule

Ownership is recorded in `/opt/opencode/tailscale-serve.state`, root-owned mode `0600`. The script writes it as compact JSON atomically. It uses a temp file in `/opt/opencode`, `chmod 0600`, and `mv -f`. Fields are shown pretty-printed here:

```json
{
  "version": 1,
  "hostname": "box.tail1234.ts.net",
  "hostport": "box.tail1234.ts.net:443",
  "port": 443,
  "access": "serve",
  "target": "http://127.0.0.1:49374"
}
```

`tailscale-setup.sh` never runs `tailscale serve reset`, `tailscale funnel reset`, or legacy `--reset`. It preserves handlers on other hosts and ports. It reads only `tailscale serve status --json`. Normalization treats missing, null, or empty `Web`, `TCP`, and `AllowFunnel` as empty objects. It rejects malformed JSON or non-object containers without mutations. State-file validation requires version 1 and exact hostname, hostport, port, access, and target matches. Malformed or mismatched state makes `apply` and `remove` refuse without mutation.

The live-state classifier works in priority order:

- Any other `.Web` key on the configured port yields `refuse:web-port-collision`. To recover, redeploy with `tailscaleHttpsPort=8443` or `10000`, or manually remove the unrelated handler. Never reset.
- `.TCP[port]` exists without `.HTTPS == true` yields `refuse:tcp-port-collision`.
- `.TCP[port]` is HTTPS but `.Web[hostport]` is absent yields `refuse:orphan-tcp`.
- No handler and no TCP entry yields `create:serve` or `create:funnel`.
- A `hostport` handler exists but is not exactly `/` proxying to the trimmed loopback target yields `refuse:handler-drift`.
- An exact handler exists but the TCP HTTPS entry is missing or false yields `refuse:inconsistent-tcp`.
- Desired `serve` with `.AllowFunnel[hostport] == true` yields `refuse:funnel-public`. The script never silently makes a live public handler private.
- An exact handler with matching visibility yields `adopt:serve` or `adopt:funnel`. An exact private handler with desired `funnel` yields `enable:funnel`.

Mutations are wrapped in `timeout 90`. They call `tailscale serve --bg --yes --https=<port> http://127.0.0.1:49374` or `tailscale funnel --bg --yes --https=<port> http://127.0.0.1:49374`. After creation or Funnel enable, the script re-reads normalized live status. It requires the exact handler and expected visibility before writing state. For Serve, funnel must be false or absent. For Funnel, funnel must be true. `funnel` prints the public-access warning before registration. If the command succeeds but `AllowFunnel` remains false, `apply` fails without writing state and prints prerequisites and the warning. `--yes` does not grant admin or node-attribute approval.

`remove` with no state file prints `no owned Tailscale Serve handler recorded` and exits 0. Otherwise it validates recorded state. It requires no other web handler on the same port, an exact handler and target, HTTPS TCP, and recorded visibility. It then runs only `tailscale serve --https=<port> off` or `tailscale funnel --https=<port> off`. It verifies the recorded handler disappeared and removes the state file. It does not touch unrelated ports, stop or disable `tailscaled.service`, or uninstall Tailscale.

MOTD validates the state file and live status directly with jq and a 3-second timeout. It does not source the bucket-hosted setup script. It shows the URL and pairing or TUI commands only when state matches desired config and the live handler and visibility match. It shows the Funnel warning only when configured for Funnel and `AllowFunnel` is actually true. Otherwise it prints `Tailscale Serve not configured` with recovery instructions. The instructions cover the manual auth-key upload fallback and `apply`. It avoids a dead URL. Fresh deployments are primed automatically by the deployment trigger.

## Runtime supervision and configuration

- **OpenCode binary.** The binary is `/home/ubuntu/.opencode/bin/opencode`. It is installed as `ubuntu` from the official curl installer at the `opencodeVersion` context value. The curl layout lets `opencode upgrade` detect the curl install method later.
- **Managed service configuration.** The file is `/home/ubuntu/.config/opencode/service.json`, mode `0600`, owned by `ubuntu`. First boot initializes hostname `127.0.0.1`, port `49374`, and the password from `OPENCODE_PASSWORD`. The service registers itself under `/home/ubuntu/.local/state/opencode/service.json`. That registration lets `opencode pair` discover the service while `opencode.service` runs.
- **Systemd supervision.** `opencode.service` runs `/home/ubuntu/.opencode/bin/opencode serve --service` in the foreground as `ubuntu`. It sets `HOME=/home/ubuntu`, XDG directories under the home directory, `WorkingDirectory=/home/ubuntu/workspace`, `Restart=always`, and `RestartSec=5`. It has `Requires=opencode-secrets.service` and is ordered `After=network-online.target opencode-secrets.service`. The service environment loads provider credentials from `EnvironmentFile=/opt/opencode/secrets.env`. Provider keys are never stored in CDK context, the template, or user data. Add provider keys to that root-owned file and restart the unit, or use OpenCode's own authentication.
- **Caddy, the default.** `/etc/caddy/Caddyfile` uses the configured `hostname` as the site address. This enables Caddy automatic HTTPS with Let's Encrypt and HTTP-to-HTTPS redirects on public TCP 80 and 443. Caddy reverse-proxies to `127.0.0.1:49374` with `flush_interval -1` for WebSocket and SSE streaming. Caddy has no auth layer.
- **Tailscale, the optional exposure.** `tailscaled.service` comes from the official Tailscale Ubuntu package. The downloaded `tailscale-setup.sh` installs or upgrades Tailscale if it is missing or older than `1.52.0`. Version `1.52.0` is the minimum required for `--https`, `--bg`, and `--yes` on Serve and Funnel. The script configures the official package repository from the Ubuntu codename keyring and list. It runs apt with lock timeouts and `DEBIAN_FRONTEND=noninteractive`. It then enables and starts `tailscaled.service`. The script registers Serve or Funnel with `--bg`. Tailscale's own daemon state persists the handler across reboot. No additional systemd unit manages Serve. `/opt/opencode/tailscale-serve.state` is the ownership record. `/opt/opencode/bin/tailscale-setup.sh` is the mode `0750` loader. `/opt/opencode/bin/tailscale-setup.sh status` fetches and verifies the script and prints the state file read-only. Logs are in journald for `tailscaled.service`, `opencode.service`, and `opencode-secrets.service`, plus `/var/log/opencode-bootstrap.log`.
- **Update and backup scripts.** `update.sh` restarts only `opencode.service`. Caddy or the Tailscale Serve or Funnel handler keeps proxying the loopback server. `backup-sync.sh` and the nightly cron are unchanged and run in both modes. They prune only recognized artifacts under `backups/`. They never touch `tailscale/<InstanceName>/auth-key` or `tailscale/<InstanceName>/tailscale-setup.sh`, which are not part of the backup set.
- **Logs.** Bootstrap logs to `/var/log/opencode-bootstrap.log`. Systemd units log to journald with `journalctl -u opencode.service` and `journalctl -u opencode-secrets.service`. They also log with `journalctl -u caddy` or `journalctl -u tailscaled.service`. The OpenCode server uses `SyslogIdentifier=opencode`.
- **Lifecycle caveat.** Systemd supervises the managed service. Use `systemctl` for start, stop, and restart. OpenCode `service get`, `service set`, and `service status` commands read and write the same managed service configuration and registration. `service set` stops the running background process it finds. Stop `opencode.service` first when you deliberately change service config, then start it again. OpenCode managed-service mode is an internal contract. Verify commands and behavior after upgrades.

## Backup and recovery model

The deployment keeps two independent recovery layers. They are identical in both exposure modes:

1. **Lightsail AutoSnapshot.** The snapshot runs daily at 03:00 UTC with the Lightsail default seven-day window. It recovers the whole instance only while the instance still exists. AutoSnapshots belong to the instance and are deleted with it.
2. **Nightly OpenCode state backup.** The backup runs at 04:30 UTC. The job writes a SQLite-consistent database copy and a non-secret config archive locally. It syncs them to the private retained bucket in the `OpenCodeLightsail` stack. It verifies fresh uploads. It never prunes the newest valid artifact set or `secrets.env`.

The backup job produces `opencode-db-<UTC stamp>.db`. When non-secret config files exist it also produces `opencode-config-<UTC stamp>.tar.gz`. Database backups contain sessions and provider credentials and must be treated as secrets. Config archives exclude `service.json` and `cli.json`. The Tailscale auth key and setup script objects are separate bucket objects outside `backups/`. Backups do not include them in `secrets.env` or backup archives, and backups never delete them. As described above, the deployment trigger uploads both the auth key object from the Parameter Store SecureString and the setup script object. `tailscale-setup.sh` deletes the auth key object after successful verified enrollment. It never deletes the setup script object.

The bucket persists across normal `pnpm destroy` because of its retain policies. `OpenCodeLightsail` destroys the instance, static IP, DNS record, and AutoSnapshots. Redeploying with that retained bucket requires importing it into the new stack first. Then deploy and check drift and access. Bootstrap reuses `secrets.env` with the same password and reuses existing backups.

Instance updates, replacement, and Tailscale key rotation have additional constraints. See [Replacement, duplicate names, and snapshot caveats](#replacement-duplicate-names-and-snapshot-caveats).

### Replacement, duplicate names, and snapshot caveats

- **Tailscale config changes update the instance in place.** Changing `tailscaleHostname`, `tailscaleAccess`, `tailscaleHttpsPort`, the Tailscale setup script or loader content, or other UserData-rendering inputs updates `UserData` and `Networking.Ports` in place. CloudFormation preserves the same instance name, static IP, root disk, Workspace, local backups, and Tailscale node state. It does not rerun cloud-init, user data, or bootstrap. The running instance keeps its old rendered loader and bootstrap files and its old SHA-256 expectation. The old loader rejects a bucket script with a different hash until the loader and runtime are synced. It also keeps its old firewall and service state. To apply the change on the existing instance, sync the newly rendered loader, user-data, and bootstrap files from the deployed stack template. Then run `tailscale-setup.sh apply`, or run `tailscale-setup.sh apply --reauth` when appropriate. Avoid rerunning the full bootstrap unnecessarily. Alternatively, intentionally replace the instance by changing `bundleId`, `blueprintId`, or `instanceName`, or delete and recreate it. Before intentional replacement, run a backup or snapshot. Run `tailscale-setup.sh remove` on the old instance if it is reachable. Delete or deauthorize the old Tailscale device in the admin console, or choose a new `tailscaleHostname`, to avoid duplicate MagicDNS names. The deployment trigger reads the configured Parameter Store SecureString. It uploads the auth key object then the setup script for the replacement's exact context. If the old key was single-use and consumed, store a fresh tagged key in Parameter Store first. Alternatively, overwrite the bucket auth-key object if the trigger does not re-run because only the value changed. After replacement, grant bucket access if needed. Wait for bootstrap, which runs `apply` automatically. Verify, then restore OpenCode state and the Workspace from backups and upstream git. Switching between `exposure=caddy` and `exposure=tailscale` updates the instance's UserData and firewall ports in place without rerunning bootstrap. The ports change between 22, 80, and 443 and 22 only. Either sync the new rendered entry-point assets and stop the old service, or intentionally replace the instance. Caddy DNS and TLS flags are required only in Caddy mode. `tailscaleAccess=funnel` must be dropped under Caddy.
- **Duplicate MagicDNS names.** The old tailnet device retains the hostname even after the instance is gone. Enrollment verification fails on duplicate or conflicting names, wrong tags, or a wrong MagicDNS suffix. Delete or deauthorize the old device, or re-enroll with a new tagged key via `apply --reauth`, before expecting Serve or Funnel to register.
- **Snapshot restore.** A Lightsail snapshot includes the local Tailscale node state and `/opt/opencode/tailscale-serve.state`. It includes the loader, not the full setup script. Restoring it to a new instance while the old instance still runs or remains authorized risks duplicate node identity and name conflicts. Do not run both concurrently against the same tailnet identity. Ensure the deployment trigger has uploaded the matching auth key and setup script objects. Redeploy if its context or asset changed. Remember that changing only the Parameter Store value does not re-run the trigger. Then either delete the old Tailscale device and re-enroll with a fresh tagged key, using `apply --reauth` or `apply` after updating Parameter Store and the bucket object. Or run `tailscale logout` on the restored instance, delete the old device in the admin console, store and upload a new key, and run `apply`. Verify `tailscale status --json`, state, and the live handler afterward. Attach the stack static IP per the runbook restore procedure. Inspect MOTD or status before exposing traffic.
- **No automatic tailnet cleanup.** Stack destroy, instance replacement, and `remove` do not delete tailnet devices, revoke keys, or delete the setup-script object. Stack destroy does not delete the Parameter Store parameter. `tailscale-setup.sh` removes only the bucket auth-key object after successful verified enrollment. Delete any remaining bucket objects, Parameter Store parameter, local key files, and Tailscale devices explicitly.

Operator procedures for Tailscale deploy, verification, rotation, rollback, teardown, backups, restore, updates, and password rotation live in `docs/runbook.md`. Quick-start commands are in `README.md`.
