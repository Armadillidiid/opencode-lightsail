# OpenCode on AWS Lightsail

CDK stack that deploys a persistent [OpenCode](https://opencode.ai) server on one AWS Lightsail instance. Browser and terminal clients connect over HTTPS while sessions, tools, and shell commands keep running on the instance.

## Architecture

```mermaid
flowchart LR
  B["Browser / Local TUI"] -->|"HTTPS + WebSocket"| E["Caddy (default) or Tailscale Serve / Funnel"]
  subgraph LS["Lightsail instance"]
    E --> OC["OpenCode server"]
    OC --> DB[("SQLite")]
    OC --> BK["backups/"]
  end
  BK -->|"cron sync"| S3[("Lightsail bucket")]
  SNAP["Daily snapshot"] -.-> DB
```

OpenCode listens only on `127.0.0.1:49374`. Caddy or Tailscale terminates HTTPS and proxies WebSocket and SSE traffic to it. See [Architecture](docs/architecture.md) for stack layout and trust boundaries.

## Exposure modes

**Tailscale Serve is recommended.** It keeps OpenCode on your tailnet only and opens no public 80 or 443 ports. Inbound TCP is SSH 22 only. Access requires a tailnet grant or ACL plus OpenCode authentication.

Use **Tailscale Funnel** only when public access is genuinely required. It reduces host exposure and hides the instance origin compared with Caddy, but anyone with the URL can reach OpenCode. Tailnet grants do not protect Funnel, and Tailscale advises against using it for sensitive data.

**Caddy** remains the default when you omit `exposure` and is a supported fallback. It serves public HTTPS on ports 80 and 443.

| Mode                                           | Entry point              | Inbound TCP |
| ---------------------------------------------- | ------------------------ | ----------- |
| `exposure=tailscale`, `tailscaleAccess=serve`  | Tailscale Serve, tailnet | 22 only     |
| `exposure=tailscale`, `tailscaleAccess=funnel` | Tailscale Funnel, public | 22 only     |
| `exposure=caddy` (default)                     | Caddy, public            | 22, 80, 443 |

## Requirements

- Node.js 24, pnpm 11, AWS CLI v2, and credentials for the target account.
- AWS CDK bootstrapped in the target account and region. `CDK_DEFAULT_ACCOUNT` and `CDK_DEFAULT_REGION` select them, and the region defaults to `eu-west-2`. See [before you deploy](docs/runbook.md#before-you-deploy).
- A DNS zone for `hostname` for Caddy mode, or the Tailscale prerequisites below.

## Deploy Tailscale Serve

In the Tailscale admin console, enable MagicDNS and HTTPS Certificates, define `tag:opencode-lightsail` with access grants, and create a preauthorized tagged auth key. Keep the key secret. Never put it in CDK context or commit it.

Store the auth key in an operator-managed Parameter Store SecureString before deploying. The default parameter path is `/opencode-lightsail/<InstanceName>/tailscale-auth-key`; override the name/path (never the value) with the optional `tailscaleAuthKeyParameterName` context key:

```bash
chmod 0600 tailscale-auth.key
aws ssm put-parameter \
  --name /opencode-lightsail/<InstanceName>/tailscale-auth-key \
  --type SecureString --value file://tailscale-auth.key --region <region>

pnpm install
pnpm deploy --profile <profile> \
  -c exposure=tailscale -c tailscaleHostname=<device>.<tailnet>.ts.net
```

`tailscaleHostname` is a lowercase MagicDNS FQDN like `box.tail1234.ts.net`. `tailscaleAccess` defaults to `serve`. Tailscale mode rejects `dnsMode=route53` and `tlsMode=http`.

Tailscale mode keeps the full setup script out of user data and primes the bucket automatically during deployment. The stack renders the script at synthesis time, and a Tailscale-only deployment trigger runs after the private bucket exists. It reads the SecureString with decryption, fails fast before creating any bucket credential, creates an ephemeral Lightsail bucket access key, uploads the auth key object to `tailscale/<InstanceName>/auth-key` first using those credentials, then uploads the exact rendered script to `tailscale/<InstanceName>/tailscale-setup.sh`; a missing or unreadable parameter, credential failure, upload failure, or cleanup failure after a successful upload fails the deployment with an actionable message naming the parameter or key. The trigger always attempts to delete the ephemeral access key in a `finally` block because Lightsail buckets do not support IAM-role or bucket-policy object writes and allow at most two access keys per bucket; cleanup failure after a successful upload fails deployment with a manual `aws lightsail delete-bucket-access-key` command, while cleanup failure after an upload failure is logged without masking the upload error. Both S3 uploads are wrapped in a shared bounded exponential backoff with small jitter (about 42 seconds total retry budget) for newly created Lightsail bucket access key propagation (`InvalidAccessKeyId`) and safe transient network/5xx errors; non-retryable errors such as `AccessDenied`, `SignatureDoesNotMatch`, `NoSuchBucket`, and `PermanentRedirect` fail immediately. The Lambda and trigger invocations use a 120-second timeout to cover the retry budget plus access-key cleanup. The trigger role can call `ssm:GetParameter` only on the configured parameter ARN and `lightsail:CreateBucketAccessKey`/`lightsail:DeleteBucketAccessKey` only on the exact bucket ARN (resolved from the bucket's CloudFormation `BucketArn` attribute, which ends in a bucket UUID, not the bucket name); it has no `s3:PutObject` permission. No `kms:Decrypt` statement or customer-managed KMS key resource is needed or created; the default AWS-managed `aws/ssm` key handles SecureString decryption through `GetParameter` for IAM principals in the account. The packaged Node.js 26 TypeScript handler asset's generated `config.json` carries only public configuration and never logs key material or the ephemeral secret access key. The trigger re-runs when the handler, rendered script, public configuration, parameter name, or rendered UserData changes; changing only the Parameter Store value does not re-run it (accepted design), and the next actual trigger reads the latest value. The instance installs only a small root-owned loader at `/opt/opencode/bin/tailscale-setup.sh` that downloads the configured script from the bucket, verifies its SHA-256 against the deployment, executes it with the requested arguments, and removes its temporary copy. The loader retries a briefly missing setup script object for about five minutes during deployment, then fails with clear recovery instructions.

Fresh deployments need no manual S3 auth-key upload or SSH `apply`: bootstrap enables OpenCode and cron, then runs the loader's `apply`. `tailscale-setup.sh` removes the bucket auth-key object only after enrollment succeeds and the node is verified Running with the expected identity, tag, hostname, and DNS; it leaves the object in place on failure, never touches Parameter Store, and never deletes the setup script object. The MOTD shows `Tailscale Serve not configured` with recovery instructions if setup has not completed. If you change only the SecureString value, re-run the trigger by changing a trigger input such as the parameter-name override or manually overwrite the bucket auth-key object before `apply --reauth`; see the runbook.

Changing `exposure`, `tailscaleHostname`, `tailscaleAccess`, `tailscaleHttpsPort`, or other UserData-rendering configuration updates the `AWS::Lightsail::Instance` `UserData` and `Networking.Ports` properties in place. CloudFormation does not replace the instance, so its name, static IP, root disk, Workspace, local backups, and Tailscale node state stay intact. CloudFormation also does not rerun cloud-init, user data, or bootstrap on that update: the running instance keeps its old rendered loader, bootstrap, and firewall/service state until an operator syncs the newly rendered files from the deployed stack template and runs the loader, or intentionally replaces the instance. A fresh or intentionally replaced instance runs the new bootstrap automatically. See [existing-instance updates](docs/runbook.md#update-an-existing-instance-after-a-config-change).

The standalone render command remains available for offline inspection (not required for deployment):

```bash
CDK_DEFAULT_ACCOUNT=<account> CDK_DEFAULT_REGION=<region> \
  pnpm render:tailscale-setup \
  -c exposure=tailscale -c tailscaleHostname=<device>.<tailnet>.ts.net \
  > tailscale-setup.rendered.sh
```

The loader rejects stale or wrong-context script objects on hash mismatch. Open `OpenCodeUrl` from a granted tailnet device; only TCP 22 should be open. See [Tailscale exposure](docs/runbook.md#tailscale-exposure) for policy examples, verification, rotation, and cleanup.

## Deploy Tailscale Funnel

**Funnel is public.** Anyone with the URL can reach OpenCode, and tailnet grants do not protect it. Funnel requires the `funnel` node attribute and admin enablement. It supports ports `443`, `8443`, and `10000`.

```bash
pnpm deploy --profile <profile> \
  -c exposure=tailscale -c tailscaleHostname=<device>.<tailnet>.ts.net \
  -c tailscaleAccess=funnel -c tailscaleHttpsPort=8443
```

Use the same Parameter Store SecureString setup and deploy steps as Serve, keeping `-c tailscaleAccess=funnel -c tailscaleHttpsPort=8443` in the deploy command. The deployment trigger uploads the matching auth key and Funnel setup script automatically; fresh deployments need no manual upload or SSH `apply`.

## Deploy Caddy

Omit `exposure` for the default Caddy mode.

```bash
pnpm deploy --profile <profile> -c hostname=<your-domain>
```

Point DNS at `PublicIp` with an `A` record (for Cloudflare, use DNS only). Caddy obtains HTTPS certificates after DNS resolves. Use `dnsMode=route53` with `hostedZoneId` to create the record in Route 53, or `tlsMode=http` for plain HTTP testing only. See [DNS and TLS modes](docs/runbook.md#dns-and-tls-modes-caddy-exposure-only).

## First login

```bash
ssh -i ~/.ssh/LightsailDefaultKey-<region>.pem ubuntu@<PublicIp>
sudo cat /opt/opencode/secrets.env
```

Open `OpenCodeUrl` and sign in with `OPENCODE_PASSWORD`. The MOTD shows the URL, status, workspace, and pairing commands. In Tailscale mode it shows recovery instructions (the auth-key upload fallback and `apply`) until Serve/Funnel is configured and verified.

## Connect clients

Open `OpenCodeUrl` in a browser. To create a pairing link or connect a local TUI:

```bash
opencode pair --url <OpenCodeUrl>
OPENCODE_PASSWORD='<password>' opencode --server <OpenCodeUrl>
```

See [connect and inspect](docs/runbook.md#connect-and-inspect) and the [OpenCode web docs](https://opencode.ai/docs/cli/web/).

## Update OpenCode

```bash
sudo /opt/opencode/bin/update.sh
sudo /opt/opencode/bin/update.sh 2.6.4
```

Without an argument, the script installs the latest release. Updating restarts only `opencode.service`; Caddy or Tailscale keeps proxying the loopback server.

## Teardown

```bash
pnpm destroy --profile <profile>
```

The private bucket is retained and keeps billing until you delete it. See [teardown and redeploy](docs/runbook.md#teardown-and-redeploy) for permanent bucket deletion and Tailscale cleanup.

## Configuration

Override defaults with `-c key=value`. Common keys are `exposure`, `tailscaleHostname`, `tailscaleAccess`, `tailscaleHttpsPort`, optional `tailscaleAuthKeyParameterName`, and `hostname`. See the [configuration reference](docs/runbook.md#configuration-reference) for all keys, defaults, and validation.

## Cost breakdown

Tailscale is billed separately.

| Resource           | Default configuration                                           | USD / month |
| ------------------ | --------------------------------------------------------------- | ----------- |
| Lightsail instance | `medium_3_0`: 2 vCPU, 4 GB RAM, 80 GB SSD, 4 TB transfer        | $24         |
| Lightsail bucket   | `small_1_0`: 5 GB storage, 25 GB transfer, private and retained | $1          |
| Static IP          | One IPv4                                                        | $0          |
| AutoSnapshots      | Daily x 7-day window                                            | ~$0         |
| **Total**          |                                                                 | **$25+**    |

See [Lightsail pricing](https://aws.amazon.com/lightsail/pricing/).

## Documentation

- [Runbook](docs/runbook.md)
- [Architecture](docs/architecture.md)
- [ADR 0001: Tailscale deployment trigger and Parameter Store auth key](docs/adr/0001-tailscale-trigger-parameter-store-auth-key.md)
