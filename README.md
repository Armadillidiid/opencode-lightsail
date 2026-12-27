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

```bash
pnpm install
pnpm deploy --profile <profile> \
  -c exposure=tailscale -c tailscaleHostname=<device>.<tailnet>.ts.net
```

`tailscaleHostname` is a lowercase MagicDNS FQDN like `box.tail1234.ts.net`. `tailscaleAccess` defaults to `serve`. Tailscale mode rejects `dnsMode=route53` and `tlsMode=http`.

Tailscale mode offloads the full setup script from user data to the private bucket at `tailscale/<InstanceName>/tailscale-setup.sh`. The instance installs only a small root-owned loader at `/opt/opencode/bin/tailscale-setup.sh` that downloads the configured script from the bucket, verifies its SHA-256 against the deployment, executes it with the requested arguments, and removes its temporary copy. Render the script with the same CDK account, region, and context as the deploy:

```bash
CDK_DEFAULT_ACCOUNT=<account> CDK_DEFAULT_REGION=<region> \
  pnpm render:tailscale-setup \
  -c exposure=tailscale -c tailscaleHostname=<device>.<tailnet>.ts.net \
  > tailscale-setup.rendered.sh
```

Fresh deployments are two-step. Wait for `/var/log/opencode-bootstrap.log` to finish or fail (a fresh bucket first fails clearly because the setup script object is missing), then upload both objects and run `apply`:

```bash
aws s3 cp tailscale-setup.rendered.sh \
  s3://<BucketName>/tailscale/<InstanceName>/tailscale-setup.sh --region <region>
aws s3 cp tailscale-auth.key \
  s3://<BucketName>/tailscale/<InstanceName>/auth-key --region <region>
ssh -i ~/.ssh/LightsailDefaultKey-<region>.pem ubuntu@<PublicIp>
sudo /opt/opencode/bin/tailscale-setup.sh apply
```

With an existing retained bucket, upload both objects before deploying so first boot can run `apply` unattended. The loader rejects missing, stale, or wrong-context script objects with the exact upload commands. Include the same `instanceName`, `bucketName`, `tailscaleAccess`, and `tailscaleHttpsPort` flags in the render command when you override them for the deploy. Open `OpenCodeUrl` from a granted tailnet device; only TCP 22 should be open. See [Tailscale exposure](docs/runbook.md#tailscale-exposure) for policy examples, verification, rotation, and cleanup.

## Deploy Tailscale Funnel

**Funnel is public.** Anyone with the URL can reach OpenCode, and tailnet grants do not protect it. Funnel requires the `funnel` node attribute and admin enablement. It supports ports `443`, `8443`, and `10000`.

```bash
pnpm deploy --profile <profile> \
  -c exposure=tailscale -c tailscaleHostname=<device>.<tailnet>.ts.net \
  -c tailscaleAccess=funnel -c tailscaleHttpsPort=8443
```

Use the same render, upload, and `apply` steps as Serve, keeping `-c tailscaleAccess=funnel -c tailscaleHttpsPort=8443` in both the deploy and render commands.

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

Open `OpenCodeUrl` and sign in with `OPENCODE_PASSWORD`. The MOTD shows the URL, status, workspace, and pairing commands. In Tailscale mode it shows upload and `apply` instructions until configured.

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

Override defaults with `-c key=value`. Common keys are `exposure`, `tailscaleHostname`, `tailscaleAccess`, `tailscaleHttpsPort`, and `hostname`. See the [configuration reference](docs/runbook.md#configuration-reference) for all keys, defaults, and validation.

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
