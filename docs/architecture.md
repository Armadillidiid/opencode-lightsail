# Architecture

The deployment runs one OpenCode server on one AWS Lightsail Instance in a single `OpenCodeLightsail` stack. With `exposure=caddy` (the default), Caddy is the only public entry point. With optional `exposure=tailscale`, Caddy is not installed, inbound public TCP is limited to SSH 22, and Tailscale Serve (tailnet-only HTTPS) or explicit Tailscale Funnel (public HTTPS) proxies the same loopback OpenCode server. Lightsail supplies the static IP and snapshots. The stack owns the instance, its static IP, the optional Route 53 record (Caddy mode with `route53` DNS only), the five stack outputs, and a private retained Lightsail bucket holding secrets, backups, and the Tailscale objects (deployment-uploaded setup script and auth key). Caddy exposure creates no Lambda functions, IAM roles, custom resources, SSM parameters, or KMS resources; Tailscale exposure adds a deployment trigger that reads the operator-managed Parameter Store SecureString auth key and uploads the auth key object first and the rendered setup script second.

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
│   ├── Node.js 26 Lambda asset: generated handler.mjs (types stripped at synth from checked-in TypeScript), index.mjs ESM entry wrapper (checked-in asset), and generated config.json with rendered script, auth-key object, parameter name, and public upload config; no .ts files
│   ├── IAM role: ssm:GetParameter only the configured parameter ARN; s3:PutObject only the auth-key and setup-script objects
│   ├── no kms:Decrypt statement, customer-managed KMS key, or KMS resource; default AWS-managed aws/ssm key handles decryption through GetParameter
│   └── CDK Trigger Custom::Trigger (RequestResponse; SecureString or upload failure fails deployment)
├── no Route 53 record (dnsMode must be manual; route53 is rejected)
└── outputs: PublicIp, Hostname, InstanceName, OpenCodeUrl, BucketName
```

The bucket is private with explicit `AccessRules` (no public access and no public overrides), uses bundle `small_1_0`, and takes access declaration from the instance through `ResourcesReceivingAccess: [instance.instanceName]`. It depends on the instance and is retained on stack deletion or replacement. The bucket name defaults to `opencode-lightsail-<account>` and is independent of `instanceName`. The stack has no termination protection, so a fresh `pnpm deploy` creates the instance and bucket in one pass. `fetch-secrets.sh` retries until the bucket and access appear.

In Caddy mode the five outputs are `PublicIp`, `BucketName`, `Hostname` (the configured `hostname`), `InstanceName`, and `OpenCodeUrl` (`https://<hostname>` in `auto`, `http://<PublicIp>` in `http`). In Tailscale mode the same five outputs are emitted: `Hostname` is `tailscaleHostname`, `OpenCodeUrl` is `https://<tailscaleHostname>` plus `:port` when `tailscaleHttpsPort` is not 443, and `PublicIp` remains the SSH and manual-DNS target. Before `tailscale-setup.sh apply`, Tailscale outputs describe the intended endpoint; the handler is not registered yet.

Destroying the stack with `pnpm destroy` removes the instance, static IP, DNS record, and AutoSnapshots. The retained bucket stays behind with `secrets.env`, database and config backups, and any remaining `tailscale/<InstanceName>/auth-key` or `tailscale/<InstanceName>/tailscale-setup.sh` object. Stack destroy does not delete the Tailscale node or bucket objects; `tailscale-setup.sh` removes only the auth key object after successful enrollment and verification, and never removes the setup script object. Redeploying with an existing retained or prior bucket requires importing it into the new stack with `pnpm cdk deploy --import-existing-resources --profile <profile>` (use `pnpm cdk import` only when the stack already exists). Import does not validate property values, so follow with a deploy and drift check.

A fresh bucket is granted access declaratively and `fetch-secrets.sh` retries while the bucket and access propagate. A same-name replacement instance likely does not re-apply bucket access automatically. The operator grants access promptly with `aws lightsail set-resource-access-for-bucket --bucket-name <BucketName> --resource-name <InstanceName> --access allow --region <region>`. `fetch-secrets.sh`, the Tailscale setup loader, and the downloaded `tailscale-setup.sh` each retry access-denied conditions while access propagates; the Tailscale loader and script print this grant command on timeout. The bucket retains secrets and OpenCode database/config backups, but the Workspace and AutoSnapshots do not survive replacement; see `docs/runbook.md`.

### Configuration and user-data synthesis

`CONFIG_CONTEXT_KEYS` in `lib/config/constants.ts` is the exact CDK context boundary read by `loadConfig`. Tailscale support adds five keys: `exposure`, `tailscaleHostname`, `tailscaleAccess`, `tailscaleHttpsPort`, and optional `tailscaleAuthKeyParameterName`. No auth-key value context key exists; unknown keys such as `tailscaleAuthKey` are never read and never reach resolved config or templates. `loadConfig` reads only `CONFIG_CONTEXT_KEYS`, applies defaults and validation, and reports every issue together.

- `exposure`: `caddy` (default) or `tailscale`.
- `tailscaleHostname`: optional in schema, required when `exposure=tailscale`; must be exactly `<single-device-label>.<single-tailnet-label>.ts.net` with lowercase DNS labels and no scheme or trailing dot. Validated and ignored under `caddy`.
- `tailscaleAccess`: `serve` (default) or `funnel`. `funnel` is rejected under `exposure=caddy`; `serve` is accepted and ignored under `caddy`.
- `tailscaleHttpsPort`: `443` (default), `8443`, or `10000`, accepted as an integer or all-digit string and narrowed to those literals. Ignored under `caddy`.
- `tailscaleAuthKeyParameterName`: optional Parameter Store parameter name/path override (public name only, never the secret value). It must be a valid name/path of letters, digits, `.`, `_`, `-`, and `/` (at most 1011 characters, no empty, `.`, or `..` segments). Defaults to `/opencode-lightsail/<instanceName>/tailscale-auth-key`. Validated in every mode; valid values are ignored under `caddy`.
- Cross-field rules: Tailscale requires `tailscaleHostname`, rejects `dnsMode=route53`, and rejects `tlsMode=http`. `hostname` and `recordName` remain validated in every mode but are unused by Tailscale outputs/assets. `tlsMode=auto` is accepted and unused under Tailscale.
- Resolved config carries `exposure` always and `tailscale` explicitly `undefined` under `caddy`, or `{ hostname, access, httpsPort, authKeyParameterName, authKeyObject, setupScriptObject }` under `tailscale`, where `authKeyParameterName` is the resolved Parameter Store name/path, `authKeyObject` is `tailscale/<instanceName>/auth-key`, and `setupScriptObject` is `tailscale/<instanceName>/tailscale-setup.sh`.

`lib/stack/constants.ts` maps exposure to explicit inbound firewall ports: Caddy opens TCP 22, 80, 443; Tailscale opens TCP 22 only. `lib/stack/stack.ts` creates the Route 53 record only when `exposure=caddy` and `dnsMode=route53`; Tailscale adds only the trigger workflow (and no SSM parameter or KMS key resources).

`UserDataValues` carries only `hostname`, `bucketName`, `region`, `opencodeVersion`, `backupRetentionDays`, `tlsMode`, `exposure`, and public `tailscale` fields. No secret is accepted or embedded in context, template, or user data. The token table resolves Tailscale hostname, access, HTTPS port, per-instance auth-key and setup-script object keys, the SHA-256 digest of the rendered setup script, and deployment script/state/lock paths only from that public config and deployment constants; lazy substitution means Caddy rendering never resolves Tailscale tokens and stays byte-for-byte identical. The file manifest tags Caddy-specific `motd` and `Caddyfile` entries `exposures: ["caddy"]` and adds `tailscale-setup-wrapper.sh` installed as `/opt/opencode/bin/tailscale-setup.sh` (mode `0750`) plus `motd-tailscale.sh` (mode `0755`) with `exposures: ["tailscale"]`. The full `assets/tailscale-setup.sh` is never rendered into user data. `renderTailscaleSetupScript` (also exposed by `pnpm render:tailscale-setup` for offline inspection) renders it with the same config at synthesis time; the Tailscale-only deployment trigger runs after the bucket exists, reads the SecureString parameter with decryption, uploads the auth key object to `tailscale/<InstanceName>/auth-key` first, then uploads that exact setup script text to `tailscale/<InstanceName>/tailscale-setup.sh`. The trigger packages a Node.js 26 Lambda asset at synthesis containing only plain ESM JavaScript and JSON: it strips types from the checked-in erasable TypeScript `assets/tailscale-setup-upload-handler.ts` with `node:module` `stripTypeScriptTypes` in `strip` mode into generated `handler.mjs`, copies the checked-in ESM `assets/tailscale-setup-upload-wrapper.mjs` as `index.mjs`, and generates `config.json`; the package contains no `.ts` files. `strip` mode fails synthesis fast on non-erasable TypeScript (enums, namespaces, parameter properties). `index.mjs` reads sibling generated `config.json`, resolves `@aws-sdk/client-s3` and `@aws-sdk/client-ssm` from the Lambda runtime `NODE_PATH` via `createRequire`, imports `createHandler` from `./handler.mjs`, and exports `index.handler`; the handler source still imports installed SDK types only for `pnpm typecheck`; `config.json` contains only public config (including the parameter name) and a fingerprint of the rendered script, rendered user data, and resolved config. Changing the handler source, public config/script, parameter name, or Instance-replacement-relevant config changes the asset hash and creates a new Lambda version that re-runs the trigger; changing only the Parameter Store value does not change the fingerprint or asset and does not re-run the trigger (accepted design). The trigger handler role can only `ssm:GetParameter` the configured parameter ARN and `s3:PutObject` those two object paths; it has no `kms:Decrypt` statement and no customer-managed KMS key resource is created. SecureString decryption uses the default AWS-managed `aws/ssm` key, which grants decryption to IAM principals in the account through `GetParameter`; a parameter using a customer-managed KMS key is unsupported. The handler logs no script body or secrets, and any missing/unreadable parameter or upload failure fails stack deployment with an actionable message naming the parameter. `renderUserData` selects `bootstrap.sh` or `bootstrap-tailscale.sh`, filters manifest entries by exposure, and wraps the bash script for Lightsail's prepended `#!/bin/sh`. Caddy output remains unchanged and uses the legacy gzip+base64 stub. Both raw UTF-8 UserData (limit 12 KiB) and outer CloudFormation base64 UserData (limit 16 KiB, matching Lightsail's launch-script limit) are enforced by `compressUserData` and tests for every exposure and maximum-length instance names.

## Request path and trust boundaries

### Caddy default

A browser or local TUI connects to the public hostname on TCP 443. DNS resolves the hostname to the static IP. Caddy terminates TLS, obtains and renews Let's Encrypt certificates with HTTP-01, redirects HTTP to HTTPS, and reverse-proxies requests, including WebSockets and SSE streams, to `127.0.0.1:49374`.

OpenCode binds only to loopback. Caddy adds no authentication layer. OpenCode owns web authentication and pairing. The public network can reach only SSH and Caddy. The bucket and OpenCode server are not public. Caddy needs public TCP 80/443 and a DNS A record pointing at `PublicIp`; `tlsMode=http` is a Caddy-only plain-HTTP testing mode.

### Tailscale Serve

`exposure=tailscale` with `tailscaleAccess=serve` exposes OpenCode through Tailscale Serve. A client on the tailnet resolves `tailscaleHostname` via MagicDNS and connects over HTTPS to the tagged node on `tailscaleHttpsPort` (default 443). Tailscale terminates TLS with a Tailscale HTTPS certificate for that FQDN and forwards the handler's traffic to `http://127.0.0.1:49374`. OpenCode's bind and loopback-only posture do not change.

Access requires a matching tailnet ACL/grant for the source device or user to `tag:opencode-lightsail` on the configured port, in addition to OpenCode's own password/pairing authentication. Serve does not pass Tailscale identity into OpenCode or replace OpenCode auth. The Lightsail firewall opens only inbound TCP 22; Serve traffic traverses the Tailscale tunnel, using direct connectivity or a Tailscale relay, so public TCP 80/443 is neither required nor open. `PublicIp` remains the SSH target and `Hostname`/`OpenCodeUrl` describe the Tailscale endpoint once `apply` registers the handler.

Tailscale Serve requires MagicDNS and HTTPS Certificates enabled for the tailnet. `tailscale-setup.sh` verifies node identity, tags, MagicDNS suffix, and that `CertDomains` covers `tailscaleHostname` before registering Serve. No Caddyfile, Caddy certificate, Let's Encrypt HTTP-01 challenge, Route 53 record, or managed DNS record is used. `dnsMode` must be `manual`; `tlsMode=http` is rejected and `tlsMode=auto` is accepted but unused. `hostname` and `recordName` remain validated by config but are ignored by Tailscale outputs/assets.

### Tailscale Funnel

`tailscaleAccess=funnel` registers the same loopback target as a Tailscale Funnel handler. Tailscale exposes it publicly at `https://<tailscaleHostname>` (plus `:port` for 8443 or 10000) through Tailscale's public ingress over the node's outbound Tailscale connection; Lightsail inbound TCP remains 22 only and the static IP still serves only SSH. The public Tailscale Funnel DNS name and Tailscale HTTPS certificate require MagicDNS and HTTPS Certificates to be enabled, and Funnel specifically requires tailnet admin enablement plus the `funnel` node attribute in tailnet policy. `--yes` suppresses local CLI prompts only and cannot grant admin approval; `apply` fails without recording state if `AllowFunnel` does not become true.

Funnel has no tailnet network gate: anyone with the URL can reach the OpenCode server, protected only by OpenCode's authentication. Funnel is therefore a deliberate public exposure; Tailscale advises against Funnel for sensitive data. Tailnet grants control Serve access but do not make a Funnel handler private.

## First boot and secrets

Lightsail prepends its own `#!/bin/sh` prefix to user data. The rendered user data uses a POSIX wrapper that launches the bash bootstrap. The wrapper contract lives in `lib/user-data/`. Both exposure modes share the baseline swap, toolchain, Docker, GitHub CLI, AWS CLI, Node 24/pnpm, OpenCode installation/version verification, workspace, managed-service configuration, health check, helper scripts, and backup cron.

### Caddy default first boot

With the default `exposure=caddy`, `bootstrap.sh` does the following:

1. Logs to `/var/log/opencode-bootstrap.log`. The same log is visible in the instance console output.
2. Configures a persistent 2G `/swapfile` with a `dd` fallback when `fallocate` is unavailable. It enables the swap file with `swapon` and `/etc/fstab`.
3. Installs `ca-certificates`, `curl`, `unzip`, and `openssl`. It then installs the baseline toolchain: `git`, `build-essential`, `python3`, `jq`, `ripgrep`, `libstdc++6`, and `libgcc-s1`. It also installs `sqlite3` and `cron` for nightly backups. It adds official package repositories for Caddy, Docker Engine with the Compose plugin, and GitHub CLI (`gh`), enables `docker.service`, and adds `ubuntu` to the `docker` group. `tmux` is not installed.
4. Installs Caddy from the official Caddy package repository, including the Cloudsmith GPG key and apt source. It keeps the package from running its default site until the configured Caddyfile is in place.
5. Installs AWS CLI v2 from the official installer when `aws` is missing.
6. Installs Node.js 24 from NodeSource and pnpm 11.24.0 globally.
7. Creates `/opt/opencode`, `/opt/opencode/bin`, the root-owned backup directory `/opt/opencode/backups` with mode `0700`, the root-owned `/var/log/opencode-backup.log` with mode `0640`, and the persistent Workspace `/home/ubuntu/workspace` owned by `ubuntu:ubuntu`. It preconfigures no repositories, GitHub credentials, or Git commit identity.
8. Installs OpenCode from the official installer at `https://opencode.ai/v2/install` as `ubuntu`, pinned with `--version <opencodeVersion> --no-modify-path`. The binary is `/home/ubuntu/.opencode/bin/opencode`. The bootstrap verifies the installed version and adds `~/.opencode/bin` to the `ubuntu` user `PATH` in `.profile` and `.bashrc`.
9. Writes the helper scripts under `/opt/opencode/bin/`, the systemd units under `/etc/systemd/system/`, `/etc/caddy/Caddyfile` for the configured `tlsMode`, `/etc/cron.d/opencode-backup`, and the Caddy login MOTD at `/etc/update-motd.d/99-opencode-lightsail`. The manifest in `lib/user-data/manifest.ts` defines the targets and modes. The MOTD renders the OpenCode URL, reads `OPENCODE_PASSWORD` from `/opt/opencode/secrets.env` as root at login, reports the live OpenCode version with the pinned version as fallback, shows `opencode.service` and `caddy.service` status, and prints pairing and TUI commands.
10. Validates the Caddyfile with `caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`, reloads systemd, enables the OpenCode units, and starts `opencode-secrets.service`.
11. Reads `OPENCODE_PASSWORD` from `/opt/opencode/secrets.env` and initializes the managed service configuration as `ubuntu` with `opencode service set hostname 127.0.0.1`, `opencode service set port 49374`, and `opencode service set password <fetched password>`. The password is never logged.
12. Starts or restarts `opencode.service` and polls `http://127.0.0.1:49374/api/info` with Basic auth `opencode:<password>` until the endpoint is healthy. It logs the unit status and recent journal lines and fails bootstrap if health never passes.
13. After OpenCode is healthy, enables `caddy.service` and starts or reloads it. Caddy binds public TCP 80 and 443 for `hostname`. OpenCode remains bound to `127.0.0.1:49374`.
14. Enables and restarts `cron.service` so `/etc/cron.d/opencode-backup` loads the nightly backup schedule.

### Secrets fetch in both modes

`opencode-secrets.service` is a `Type=oneshot` unit with `RemainAfterExit=yes`, ordered after `network-online.target`. It runs `fetch-secrets.sh`, which is unchanged by Tailscale exposure and does the following:

- Retries `aws s3api head-bucket` for up to 10 minutes with 40 attempts, 15 seconds apart, while the bucket becomes reachable.
- After the bucket is visible, retries `head-object` and object copies on `AccessDenied`/`403`/Forbidden while bucket access propagates.
- Downloads `s3://<BucketName>/secrets.env` to `/opt/opencode/secrets.env` when the object exists. Reboots and replacement instances reuse the same `OPENCODE_PASSWORD` through this path.
- When the object is absent (404), generates `OPENCODE_PASSWORD=$(openssl rand -hex 32)`, writes `/opt/opencode/secrets.env`, and uploads it to the bucket. It never overwrites an existing bucket object.
- Fails on any error other than a missing object and enforces mode `0600` on the local secrets file.

The bucket declares `ResourcesReceivingAccess: [instance.instanceName]`, so a fresh deployment grants the instance access as CloudFormation creates the resources. `fetch-secrets.sh` still retries while the bucket and access propagate. If access is not yet applied after a first-boot timeout, grant it manually with the Lightsail command and recover or replace the instance as documented in `docs/runbook.md`. Tailscale setup script fetching (the loader) and auth key fetching (the downloaded setup script) are separate from `fetch-secrets.sh`; neither ever writes to `secrets.env`, and `fetch-secrets.sh` remains Tailscale-free.

### Tailscale mode first boot and apply order

With `exposure=tailscale`, `bootstrap-tailscale.sh` installs the same baseline, OpenCode, workspace, helper files, service configuration, and backup cron, but omits Caddy repository/install/validation/start and installs the Tailscale MOTD instead of the Caddy MOTD. It logs start and completion with `host=<tailscaleHostname>`. After the OpenCode health check passes it:

1. Enables and restarts `cron.service` first so nightly backups survive a Tailscale failure.
2. Runs `/opt/opencode/bin/tailscale-setup.sh apply`, which is the root-owned loader.
3. On `apply` failure, prints `systemctl status tailscaled.service` and recent `journalctl -u tailscaled.service` output, logs failure, and exits non-zero. It logs completion only after `apply` succeeds.

The installed `/opt/opencode/bin/tailscale-setup.sh` is a small loader: it downloads `s3://<BucketName>/tailscale/<InstanceName>/tailscale-setup.sh` to a fresh root-only temporary directory (`mktemp -d`, mode `0700`, `umask 077`), verifies its SHA-256 against the deployment token, executes it with the original arguments, and removes the temporary copy via an EXIT trap. It never caches the script. A missing object (404) is retried 20×15s (about five minutes) while the deployment trigger uploads it, then fails with the exact render/upload commands; `AccessDenied` retries 40×15s, and a hash mismatch fails immediately without executing a stale or wrong-context script. The downloaded `tailscale-setup.sh` owns enrollment and Serve/Funnel configuration. Its `apply` and `remove` require root and acquire an exclusive non-blocking `flock` on `/run/opencode-tailscale.lock` held through cleanup; `status` is read-only and unlocked but still uses the loader. A concurrent mutating command fails with `another tailscale-setup command is running; wait for it to finish`. `apply` refuses if an existing state file is malformed, not root-owned/regular, or does not match the desired hostname, hostport, port, access, and target, printing state and live Serve status without mutation.

On a fresh deployment, the operator creates the Parameter Store SecureString before deploying. The deployment trigger runs after the bucket exists, reads the SecureString with decryption, uploads the auth key object first, then uploads the setup script object; a missing or unreadable parameter fails the deployment with an actionable message naming the parameter, and no secret is logged. The loader may briefly see a missing setup-script object while the stack deploy finishes and retries 404 up to about five minutes. Once both objects exist, first-boot `apply` enrolls, verifies the node, configures Serve/Funnel, and removes the bucket auth key object; fresh deployments need no manual S3 upload or SSH `apply` step. If enrollment, verification, Serve/Funnel configuration, or the trigger fails before cleanup, the auth key object stays in place and the MOTD prints `Tailscale Serve not configured` with recovery instructions and no URL. Because the trigger fingerprint excludes the Parameter Store value, changing only the value does not re-run the trigger: update the key object directly or change a trigger input such as `tailscaleAuthKeyParameterName` before redeploying, then run `apply --reauth`. The standalone `pnpm render:tailscale-setup` command remains available for offline inspection and is not required for deployment.

### Auth key object lifecycle

- Path: per-instance object key `tailscale/<InstanceName>/auth-key` under the private retained bucket, derived from `tailscaleAuthKeyObject(instanceName)`; deployments sharing the default account-scoped bucket with different `instanceName` values do not collide.
- Creation and parameter contract: the operator creates a tagged (`tag:opencode-lightsail`), preauthorized, non-ephemeral Tailscale key (single-use preferred with short expiry) and stores it in an operator-managed Parameter Store SecureString named by `tailscaleAuthKeyParameterName` (default `/opencode-lightsail/<InstanceName>/tailscale-auth-key`). The secret value is never accepted through CDK context, template, user data, environment, or the handler asset/config. The Tailscale deployment trigger reads the SecureString with `WithDecryption: true` and uploads it to `tailscale/<InstanceName>/auth-key` first, then uploads the setup script second. A missing, empty, non-SecureString, or unreadable parameter (including KMS decrypt failures or an unsupported customer-managed KMS key) fails the deployment fast with an actionable message naming the parameter and without key material in logs. No OAuth client enrollment, Headscale, or custom login server is supported.
- Fetch: only when `--reauth` is supplied or the node's `BackendState` is not `Running`. A `Running` node without `--reauth` skips the auth key object and only verifies identity/state; the loader still fetches and hash-verifies the setup script on every invocation. `aws s3api head-object` distinguishes 404 (immediate failure with object URI, upload command, and `apply` instruction), access denied (retries 40 times at 15-second intervals, then fails with the manual `set-resource-access-for-bucket` grant command), and other errors (immediate failure). The setup script never reads or modifies Parameter Store.
- Temporary handling: root-only temp directory `mktemp -d /run/opencode-tailscale.XXXXXX` mode `0700`, created under `umask 077`; staging and key files mode `0600`, `aws s3 cp` into the staging file, CR/LF stripped into the final key file. The key file path is passed as `tailscale up --auth-key="file:<path>"` with `--hostname=<short-name>`, `--advertise-tags="tag:opencode-lightsail"`, and `--timeout=60s`; `--force-reauth` is added only for `apply --reauth`. An EXIT trap shreds temp files (`shred -u` when available) and removes the temp directory. Key material is never logged or put in command-line arguments, and never written to `secrets.env`, CDK context, CloudFormation template, user data, outputs, MOTD, or backups.
- Cleanup and rotation: when `apply` enrolls (or re-authenticates with `--reauth`), it removes only the bucket auth key object with `aws s3 rm "s3://$B/$K" --region "$R"` after enrollment succeeds, the node is verified Running with the expected identity/tag/hostname/DNS, and Serve/Funnel configuration succeeds. On any failure the object is left in place; it never deletes the setup script object. A `Running` node without `--reauth` does not consume or delete a newly uploaded key. Deletion failure is reported as a warning with the object URI for manual cleanup. The setup script never touches Parameter Store. Rotate by updating the Parameter Store SecureString; because changing only the value does not re-run the trigger, either overwrite the bucket auth-key object manually or change a trigger input (such as `tailscaleAuthKeyParameterName`) and redeploy, then run `apply --reauth` and revoke the old key in the Tailscale admin console. Deleting the auth key does not deauthorize an existing node; delete the Tailscale device in the admin console to revoke node access. Stack destroy does not delete the node or Parameter Store parameter.

### Tailscale setup script object lifecycle

- Path: per-instance object key `tailscale/<InstanceName>/tailscale-setup.sh` under the private retained bucket, derived from `tailscaleSetupScriptObject(instanceName)` and disjoint from auth-key paths.
- Creation: the stack renders `assets/tailscale-setup.sh` at synthesis time with the same CDK account, region, and context as the deploy. The Tailscale-only deployment trigger runs after the bucket exists, uploads the auth key object first, then uploads that exact rendered script text with a scoped `PutObject`; missing/unreadable parameter or upload failure fails the deployment, and no script body or secret is logged. The rendered script contains only public deployment configuration (bucket, region, hostnames, ports, paths, auth-key object path); no secret is embedded. The loader's expected SHA-256 is derived at synthesis time from the same rendered script and embedded in user data. The trigger handler asset `config.json` carries a fingerprint of the rendered script, rendered user data, and resolved config (including `authKeyParameterName`), so changes to the setup script, handler source, loader/assets, parameter-name override, or any Instance-replacement-relevant configuration change the asset hash, create a new Lambda version, and re-execute the trigger; changing only the Parameter Store value does not change the fingerprint and does not re-run the trigger (accepted design). `pnpm render:tailscale-setup` stays available for offline inspection but is not required for deployment.
- Fetch: the loader always downloads to a fresh `mktemp -d` root-only directory (mode `0700`, `umask 077`) on every `apply`, `remove`, or `status` invocation, verifies the local copy's SHA-256, then executes it with the original arguments and deletes the temporary directory on exit. There is no persistent cache, so stale-script and concurrent-update races are avoided; a mismatched object is never executed. `aws s3 cp` distinguishes 404 (retries 20 times at 15-second intervals, about five minutes, while deployment uploads the object, then fails with the exact render/upload commands), access denied (retries 40 times at 15-second intervals, then prints the manual `set-resource-access-for-bucket` grant command), and other errors (immediate failure). Hash mismatch fails immediately with the upload instructions.
- Cleanup and rotation: the loader never deletes the bucket object, the setup script never deletes it, and the trigger never deletes it either. Changing the asset, deployment context, or instance name changes the rendered script, expected SHA-256, or object path, replaces the instance, and re-runs the trigger on deployment to overwrite the matching object. Keep the object while the deployment is active or may be replaced; delete it manually alongside any remaining auth key object when rolling back or decommissioning.

### Node verification and HTTPS preflight

After enrollment (or immediately for a `Running` node without `--reauth`), `tailscale-setup.sh` verifies all of:

- `BackendState == Running`.
- `Self.DNSName` with trailing dot stripped equals `tailscaleHostname`.
- `Self.Tags` contains `tag:opencode-lightsail`.
- `CurrentTailnet.MagicDNSSuffix` normalized equals the configured tailnet suffix; if `MagicDNSEnabled` is present it must be true (missing field is tolerated for version compatibility).
- At least one `.CertDomains` entry covers `tailscaleHostname`: exact hostname, wildcard `*.` matching exactly one leading device label, or a label-boundary suffix match; raw string suffix matches are rejected. Missing coverage fails with instructions to enable MagicDNS and HTTPS Certificates, before Serve/Funnel registration.

On identity/DNS/tag mismatch, the script prints observed DNS name, suffix, and tags plus instructions to delete/deauthorize the conflicting device in the admin console or re-enroll with a new tagged key via `apply --reauth`; it never proceeds to Serve/Funnel. Duplicate MagicDNS names after replacement fail here; delete the old device first or choose a new `tailscaleHostname`. Enrollment waits up to 60 seconds for `Running` or `NeedsLogin` after enabling `tailscaled.service` and up to 120 seconds for `Running` with a non-empty DNS name after `tailscale up`.

### Serve/Funnel ownership and no-reset rule

Ownership is recorded in `/opt/opencode/tailscale-serve.state`, root-owned mode `0600`, written as compact JSON atomically with a temp file in `/opt/opencode`, `chmod 0600`, and `mv -f`. Fields (shown pretty-printed here):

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

`tailscale-setup.sh` never runs `tailscale serve reset`, `tailscale funnel reset`, or legacy `--reset`. It preserves handlers on other hosts and ports and reads only `tailscale serve status --json`. Normalization treats missing/null/empty `Web`, `TCP`, and `AllowFunnel` as empty objects and rejects malformed JSON or non-object containers without mutations. State-file validation requires version 1 and exact hostname, hostport, port, access, and target matches; malformed or mismatched state makes `apply` and `remove` refuse without mutation.

The live-state classifier, in priority order:

- Any other `.Web` key on the configured port -> `refuse:web-port-collision` (recovery: redeploy with `tailscaleHttpsPort=8443` or `10000`, or manually remove the unrelated handler; never reset).
- `.TCP[port]` exists without `.HTTPS == true` -> `refuse:tcp-port-collision`.
- `.TCP[port]` is HTTPS but `.Web[hostport]` is absent -> `refuse:orphan-tcp`.
- No handler and no TCP entry -> `create:serve` or `create:funnel`.
- `hostport` handler exists but is not exactly `/` proxying to the trimmed loopback target -> `refuse:handler-drift`.
- Exact handler exists but TCP HTTPS entry is missing/false -> `refuse:inconsistent-tcp`.
- Desired `serve` but `.AllowFunnel[hostport] == true` -> `refuse:funnel-public` (live public handler is never silently made private).
- Exact handler with matching visibility -> `adopt:serve` or `adopt:funnel`; exact private handler with desired `funnel` -> `enable:funnel`.

Mutations are wrapped in `timeout 90` and call `tailscale serve --bg --yes --https=<port> http://127.0.0.1:49374` or `tailscale funnel --bg --yes --https=<port> http://127.0.0.1:49374`. After creation or Funnel enable, the script re-reads normalized live status and requires the exact handler plus expected visibility (Serve: funnel false/absent; Funnel: funnel true) before writing state. `funnel` prints the public-access warning before registration; if the command succeeds but `AllowFunnel` remains false, `apply` fails without writing state and prints prerequisites and the warning. `--yes` does not grant admin/node-attribute approval.

`remove` with no state file prints `no owned Tailscale Serve handler recorded` and exits 0. Otherwise it validates recorded state, requires no other web handler on the same port, exact handler/target, HTTPS TCP, and recorded visibility, then runs only `tailscale serve --https=<port> off` or `tailscale funnel --https=<port> off`. It verifies the recorded handler disappeared and removes the state file. It does not touch unrelated ports, stop or disable `tailscaled.service`, or uninstall Tailscale.

MOTD validates the state file and live status directly with jq and a 3-second timeout instead of sourcing the bucket-hosted setup script; it shows the URL and pairing/TUI commands only when state matches desired config and live handler/visibility matches, and shows the Funnel warning only when configured for Funnel and `AllowFunnel` is actually true. Otherwise it prints `Tailscale Serve not configured` with recovery instructions (the manual auth-key upload fallback and `apply`) and avoids a dead URL; fresh deployments are primed automatically by the deployment trigger.

## Runtime supervision and configuration

- **OpenCode binary:** `/home/ubuntu/.opencode/bin/opencode`, installed as `ubuntu` from the official curl installer at the `opencodeVersion` context value. The curl layout lets `opencode upgrade` detect the curl install method later.
- **Managed service configuration:** `/home/ubuntu/.config/opencode/service.json`, mode `0600`, owned by `ubuntu`. First boot initializes hostname `127.0.0.1`, port `49374`, and the password from `OPENCODE_PASSWORD`. The service registers itself under `/home/ubuntu/.local/state/opencode/service.json`. That registration lets `opencode pair` discover the service while `opencode.service` runs.
- **Systemd supervision:** `opencode.service` runs `/home/ubuntu/.opencode/bin/opencode serve --service` in the foreground as `ubuntu` with `HOME=/home/ubuntu`, XDG directories under the home directory, `WorkingDirectory=/home/ubuntu/workspace`, `Restart=always`, and `RestartSec=5`. It has `Requires=opencode-secrets.service` and is ordered `After=network-online.target opencode-secrets.service`. The service environment loads provider credentials from `EnvironmentFile=/opt/opencode/secrets.env`. Provider keys are never stored in CDK context, the template, or user data. Add provider keys to that root-owned file and restart the unit, or use OpenCode's own authentication.
- **Caddy (default):** `/etc/caddy/Caddyfile` uses the configured `hostname` as the site address. This enables Caddy automatic HTTPS with Let's Encrypt and HTTP-to-HTTPS redirects on public TCP 80 and 443. Caddy reverse-proxies to `127.0.0.1:49374` with `flush_interval -1` for WebSocket and SSE streaming. Caddy has no auth layer.
- **Tailscale (optional exposure):** `tailscaled.service` comes from the official Tailscale Ubuntu package. The downloaded `tailscale-setup.sh` installs or upgrades Tailscale if missing or older than `1.52.0` (minimum required for `--https`, `--bg`, and `--yes` on Serve/Funnel): it configures the official package repository from the Ubuntu codename keyring/list, runs apt with lock timeouts and `DEBIAN_FRONTEND=noninteractive`, then enables and starts `tailscaled.service`. Serve/Funnel is registered with `--bg` and persists across reboot in Tailscale's own daemon state; no additional systemd unit manages Serve. `/opt/opencode/tailscale-serve.state` is the ownership record; `/opt/opencode/bin/tailscale-setup.sh` is the mode `0750` loader; `/opt/opencode/bin/tailscale-setup.sh status` fetches/verifies the script and prints the state file read-only. Logs are in journald for `tailscaled.service`, `opencode.service`, and `opencode-secrets.service`, plus `/var/log/opencode-bootstrap.log`.
- **Update and backup scripts:** `update.sh` restarts only `opencode.service`; Caddy or the Tailscale Serve/Funnel handler keeps proxying the loopback server. `backup-sync.sh` and the nightly cron are unchanged and run in both modes; they prune only recognized artifacts under `backups/` and never touch `tailscale/<InstanceName>/auth-key` or `tailscale/<InstanceName>/tailscale-setup.sh`, which are not part of the backup set.
- **Logs:** Bootstrap logs to `/var/log/opencode-bootstrap.log`. Systemd units log to journald with `journalctl -u opencode.service`, `journalctl -u opencode-secrets.service`, and `journalctl -u caddy` or `journalctl -u tailscaled.service`. The OpenCode server uses `SyslogIdentifier=opencode`.
- **Lifecycle caveat:** Systemd supervises the managed service. Use `systemctl` for start, stop, and restart. OpenCode `service get`, `service set`, and `service status` commands read and write the same managed service configuration and registration. `service set` stops the running background process it finds. Stop `opencode.service` first when you deliberately change service config, then start it again. OpenCode managed-service mode is an internal contract. Verify commands and behavior after upgrades.

## Backup and recovery model

The deployment keeps two independent recovery layers, identical in both exposure modes:

1. **Lightsail AutoSnapshot:** daily at 03:00 UTC with the Lightsail default seven-day window. It recovers the whole instance only while the instance still exists. AutoSnapshots belong to the instance and are deleted with it.
2. **Nightly OpenCode state backup:** at 04:30 UTC, the backup job writes a SQLite-consistent database copy and non-secret config archive locally and syncs them to the private retained bucket in the `OpenCodeLightsail` stack. It verifies fresh uploads and never prunes the newest valid artifact set or `secrets.env`.

The backup job produces `opencode-db-<UTC stamp>.db` and, when non-secret config files exist, `opencode-config-<UTC stamp>.tar.gz`. Database backups contain sessions and provider credentials and must be treated as secrets. Config archives exclude `service.json` and `cli.json`. The Tailscale auth key and setup script objects are separate bucket objects outside `backups/`, are not included in `secrets.env` or backup archives, and are never deleted by backups. The deployment trigger uploads both the auth key object (from the Parameter Store SecureString) and the setup script object; `tailscale-setup.sh` deletes the auth key object after successful verified enrollment and never deletes the setup script object. The standalone render command remains available for offline inspection.

The bucket persists across normal `pnpm destroy` because of its retain policies, while `OpenCodeLightsail` destroys the instance, static IP, DNS record, and AutoSnapshots. Redeploying with that retained bucket requires importing it into the new stack first, then deploying and checking drift and access; bootstrap reuses `secrets.env` (same password) and existing backups. Replacing the instance by changing `bundleId`, `blueprintId`, `exposure`, `instanceName`, `bucketName`, `tailscaleHostname`, `tailscaleAccess`, `tailscaleHttpsPort`, the Tailscale setup script/loader content, or another user-data input replaces the instance and keeps the bucket and its data, but bucket access may need the documented manual grant. The deployment trigger re-runs on any of those Tailscale-relevant changes (and on a `tailscaleAuthKeyParameterName` change) and uploads the auth key object first and the matching setup script object second from the Parameter Store value at that time. Changing only the Parameter Store value does not re-run the trigger; overwrite the bucket auth-key object manually or change a trigger input before redeploying. A replacement instance loses its root disk and thus the Workspace and local backups; restore OpenCode state manually from `backups/`, recover Workspace from upstream git remotes, and run a final backup before replacing. Auth-key rotation does not change user data: update the Parameter Store SecureString, refresh the bucket auth-key object (trigger rerun or manual overwrite), and run `tailscale-setup.sh apply --reauth` on the existing instance; the script deletes the bucket object on success. The setup-script object must stay present and hash-matching for any `apply`, `remove`, or `status` invocation.

### Replacement, duplicate names, and snapshot caveats

- **Tailscale config changes replace the instance:** changing `tailscaleHostname`, `tailscaleAccess`, `tailscaleHttpsPort`, the Tailscale setup script/loader content, or the configured `instanceName` changes rendered user data (including the expected setup-script hash or object path), so CloudFormation replaces the instance and loses root-disk state unless backed up. Before replacement, run `tailscale-setup.sh remove` on the old instance if reachable and delete/deauthorize the old Tailscale device in the admin console (or choose a new `tailscaleHostname`) to avoid duplicate MagicDNS names. The deployment trigger reads the configured Parameter Store SecureString and uploads the auth key object then the setup script for the replacement's exact context; if the old key was single-use/consumed, store a fresh tagged key in Parameter Store first (or overwrite the bucket auth-key object if the trigger does not re-run because only the value changed). After replacement, grant bucket access promptly, wait for bootstrap (which runs `apply` automatically), verify, and restore OpenCode state from bucket backups. Switching between `exposure=caddy` and `exposure=tailscale` also replaces the instance, swaps firewall ports (22/80/443 vs 22 only) and entry-point assets, and requires Caddy DNS/TLS flags only in Caddy mode; `tailscaleAccess=funnel` must be dropped under Caddy.
- **Duplicate MagicDNS names:** the old tailnet device retains the hostname even after the instance is gone. Enrollment verification fails on duplicate/conflicting names, wrong tags, or wrong MagicDNS suffix; delete/deauthorize the old device (or re-enroll with a new tagged key via `apply --reauth`) before expecting Serve/Funnel to register.
- **Snapshot restore:** a Lightsail snapshot includes the local Tailscale node state and `/opt/opencode/tailscale-serve.state` (and the loader, not the full setup script). Restoring it to a new instance while the old instance still runs or remains authorized risks duplicate node identity/name conflicts. Do not run both concurrently against the same tailnet identity. Ensure the deployment trigger has uploaded the matching auth key and setup script objects (redeploy if its context or asset changed; remember changing only the Parameter Store value does not re-run the trigger), then either delete the old Tailscale device and re-enroll with a fresh tagged key (`apply --reauth` / `apply` after updating Parameter Store and the bucket object), or `tailscale logout` on the restored instance, delete the old device in the admin console, store/upload a new key, and run `apply`. Verify `tailscale status --json`, state, and live handler afterward. Attach the stack static IP per the runbook restore procedure; inspect MOTD/status before exposing traffic.
- **No automatic tailnet cleanup:** stack destroy, instance replacement, and `remove` do not delete tailnet devices, revoke keys, or delete the setup-script object, and stack destroy does not delete the Parameter Store parameter. `tailscale-setup.sh` removes only the bucket auth-key object after successful verified enrollment; delete any remaining bucket objects, Parameter Store parameter, local key files, and Tailscale devices explicitly.

Operator procedures for Tailscale deploy, verification, rotation, rollback, teardown, backups, restore, updates, and password rotation live in `docs/runbook.md`. Quick-start commands are in `README.md`.
