# OpenCode on AWS Lightsail

This CDK stack deploys one persistent [OpenCode](https://opencode.ai) server on one AWS Lightsail instance. Browser and terminal clients connect over HTTPS. Sessions, tools, and shell commands keep running on the instance.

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

OpenCode listens only on `127.0.0.1:49374`. Caddy or Tailscale terminates HTTPS and proxies WebSocket and SSE traffic to that address. See [Architecture](docs/architecture.md) for the stack layout and trust boundaries.

## Exposure modes

**Tailscale Serve is the recommended mode.** It keeps OpenCode on your tailnet and opens no public port 80 or 443. Inbound TCP is SSH 22 only. Access requires a tailnet grant or ACL, plus OpenCode authentication.

Use **Tailscale Funnel** only when you need public access. It exposes fewer host ports and hides the instance origin compared with Caddy, but anyone with the URL can reach OpenCode. Tailnet grants do not protect Funnel. Tailscale advises against Funnel for sensitive data.

**Caddy** is the default when you omit `exposure`. It is a supported fallback that serves public HTTPS on ports 80 and 443.

| Mode                                           | Entry point              | Inbound TCP |
| ---------------------------------------------- | ------------------------ | ----------- |
| `exposure=tailscale`, `tailscaleAccess=serve`  | Tailscale Serve, tailnet | 22 only     |
| `exposure=tailscale`, `tailscaleAccess=funnel` | Tailscale Funnel, public | 22 only     |
| `exposure=caddy`, default                     | Caddy, public            | 22, 80, 443 |

## Requirements

- Node.js 24, pnpm 11, AWS CLI v2, and credentials for the target account.
- AWS CDK bootstrapped in the target account and region. `CDK_DEFAULT_ACCOUNT` and `CDK_DEFAULT_REGION` select them. The region defaults to `eu-west-2`. See [before you deploy](docs/runbook.md#before-you-deploy).
- A DNS zone for `hostname` in Caddy mode, or the Tailscale prerequisites below.

## Deploy Tailscale Serve

In the Tailscale admin console, enable MagicDNS and HTTPS Certificates. Define `tag:opencode-lightsail` with access grants. Create a preauthorized tagged auth key. Keep the key secret. Never put it in CDK context or commit it.

Store the auth key in a Parameter Store SecureString that you manage before you deploy. The default parameter path is `/opencode-lightsail/<InstanceName>/tailscale-auth-key`. Override the name or path with the optional `tailscaleAuthKeyParameterName` context key. Never put the value in context.

```bash
chmod 0600 tailscale-auth.key
aws ssm put-parameter \
  --name /opencode-lightsail/<InstanceName>/tailscale-auth-key \
  --type SecureString --value file://tailscale-auth.key --region <region>

pnpm install
pnpm deploy --profile <profile> \
  -c exposure=tailscale -c tailscaleHostname=<device>.<tailnet>.ts.net
```

`tailscaleHostname` is a lowercase MagicDNS FQDN such as `box.tail1234.ts.net`. `tailscaleAccess` defaults to `serve`. Tailscale mode rejects `dnsMode=route53` and `tlsMode=http`.

During deployment, a Tailscale-only trigger reads the SecureString and uploads the auth key and the rendered setup script to the private bucket. Bootstrap then runs the loader's `apply`. Fresh deployments need no manual S3 upload or SSH `apply`.

The loader at `/opt/opencode/bin/tailscale-setup.sh` downloads the setup script, verifies its SHA-256, and runs it. The setup script removes the bucket auth-key object only after enrollment succeeds and the node passes its identity checks. If setup does not complete, the MOTD prints `Tailscale Serve not configured` with recovery steps. See [Tailscale exposure](docs/runbook.md#tailscale-exposure) for trigger behavior, policy examples, verification, rotation, and cleanup.

If you change only the SecureString value, the trigger does not rerun. Overwrite the bucket auth-key object manually, or change a trigger input such as `tailscaleAuthKeyParameterName`, then redeploy and run `apply --reauth`. See the runbook for the rotation steps.

Changing `exposure`, `tailscaleHostname`, `tailscaleAccess`, `tailscaleHttpsPort`, or other configuration that renders user data updates `UserData` and `Networking.Ports` in place. CloudFormation keeps the instance, static IP, root disk, Workspace, local backups, and Tailscale node state. CloudFormation does not rerun cloud-init or bootstrap. The running instance keeps its old loader, bootstrap, and firewall or service state until you sync the newly rendered files and run the loader, or replace the instance. A fresh or replaced instance runs the new bootstrap automatically. See [existing-instance updates](docs/runbook.md#update-an-existing-instance-after-a-config-change).

The standalone render command is available for offline inspection. Deployment does not need it.

```bash
CDK_DEFAULT_ACCOUNT=<account> CDK_DEFAULT_REGION=<region> \
  pnpm render:tailscale-setup \
  -c exposure=tailscale -c tailscaleHostname=<device>.<tailnet>.ts.net \
  > tailscale-setup.rendered.sh
```

The loader rejects a stale or wrong-context script when the hash does not match. Open `OpenCodeUrl` from a granted tailnet device. Only TCP 22 should be open.

## Deploy Tailscale Funnel

**Funnel is public.** Anyone with the URL can reach OpenCode, and tailnet grants do not protect it. Funnel requires the `funnel` node attribute and admin enablement. It supports ports `443`, `8443`, and `10000`.

```bash
pnpm deploy --profile <profile> \
  -c exposure=tailscale -c tailscaleHostname=<device>.<tailnet>.ts.net \
  -c tailscaleAccess=funnel -c tailscaleHttpsPort=8443
```

Use the same SecureString setup as Serve. Keep `-c tailscaleAccess=funnel -c tailscaleHttpsPort=8443` in the deploy command. The deployment trigger uploads the auth key and the Funnel setup script. Fresh deployments need no manual upload or SSH `apply`.

## Deploy Caddy

Omit `exposure` to use Caddy, the default.

```bash
pnpm deploy --profile <profile> -c hostname=<your-domain>
```

Point DNS at `PublicIp` with an `A` record. For Cloudflare, use DNS only. Caddy obtains HTTPS certificates after DNS resolves. Use `dnsMode=route53` with `hostedZoneId` to create the record in Route 53. Use `tlsMode=http` only for plain HTTP testing. See [DNS and TLS modes](docs/runbook.md#dns-and-tls-modes-caddy-exposure-only).

## First login

```bash
ssh -i ~/.ssh/LightsailDefaultKey-<region>.pem ubuntu@<PublicIp>
sudo cat /opt/opencode/secrets.env
```

Open `OpenCodeUrl` and sign in with `OPENCODE_PASSWORD`. The MOTD shows the URL, status, workspace, and pairing commands. In Tailscale mode, it shows recovery steps until Serve or Funnel is configured and verified.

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

Without an argument, the script installs the latest release. The update restarts only `opencode.service`. Caddy or Tailscale keeps proxying the loopback server.

## Teardown

```bash
pnpm destroy --profile <profile>
```

The stack retains the private bucket, which keeps billing until you delete it. See [teardown and redeploy](docs/runbook.md#teardown-and-redeploy) for bucket deletion and Tailscale cleanup.

## Configuration

Override defaults with `-c key=value`. Common keys are `exposure`, `tailscaleHostname`, `tailscaleAccess`, `tailscaleHttpsPort`, the optional `tailscaleAuthKeyParameterName`, and `hostname`. See the [configuration reference](docs/runbook.md#configuration-reference) for all keys, defaults, and validation.

## Cost breakdown

Tailscale is billed separately.

| Resource           | Default configuration                                           | USD / month |
| ------------------ | --------------------------------------------------------------- | ----------- |
| Lightsail instance | `medium_3_0`: 2 vCPU, 4 GB RAM, 80 GB SSD, 4 TB transfer        | $24         |
| Lightsail bucket   | `small_1_0`: 5 GB storage, 25 GB transfer, private and retained | $1          |
| Static IP          | One IPv4                                                        | $0          |
| AutoSnapshots      | Daily snapshot with a 7-day window                              | ~$0         |
| **Total**          |                                                                 | **$25+**    |

See [Lightsail pricing](https://aws.amazon.com/lightsail/pricing/).

## Documentation

- [Runbook](docs/runbook.md)
- [Architecture](docs/architecture.md)
