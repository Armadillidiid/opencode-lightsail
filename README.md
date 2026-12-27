# OpenCode on AWS Lightsail

CDK stack that deploys a persistent [OpenCode](https://opencode.ai) server on one AWS Lightsail instance. Browser and terminal clients connect over HTTPS while sessions, tools, and shell commands keep running on the instance. The stack creates the instance, a static IP, daily AutoSnapshots, and a private retained bucket for secrets and backups. OpenCode listens only on `127.0.0.1:49374`.

Costs about $25 per month at the default size: $24 for the instance and $1 for the bucket. Tailscale is billed separately. See [Lightsail pricing](https://aws.amazon.com/lightsail/pricing/).

## Exposure modes

**Recommended: Tailscale Serve.** It keeps OpenCode on your tailnet only and opens no public 80/443 ports. Inbound TCP is SSH 22 only. Access requires a tailnet grant or ACL plus OpenCode auth. The instance's public IP is not exposed as a web endpoint.

Use **Tailscale Funnel** only when you need public access. Funnel reduces public host exposure compared with Caddy because Tailscale ingress handles HTTPS and Lightsail still opens only SSH 22. Funnel is still public internet. Anyone with the URL can reach OpenCode, tailnet grants do not protect it, and OpenCode auth is the only application gate. Tailscale advises against Funnel for sensitive data.

**Caddy** is the existing stack default when you omit `exposure`. It remains supported as the fallback, with public TCP 80/443 and Let's Encrypt certificates. In every mode, OpenCode binds to loopback and handles its own authentication.

| Mode                                           | Entry point              | Inbound TCP | Who can reach it                  |
| ---------------------------------------------- | ------------------------ | ----------- | --------------------------------- |
| `exposure=tailscale`, `tailscaleAccess=serve`  | Tailscale Serve, tailnet | 22 only     | Granted tailnet devices plus auth |
| `exposure=tailscale`, `tailscaleAccess=funnel` | Tailscale Funnel, public | 22 only     | Anyone with the URL plus auth     |
| `exposure=caddy` (stack default)               | Caddy, public 80/443     | 22, 80, 443 | Anyone with the URL plus auth     |

## Requirements

- Node.js 24, pnpm 11, AWS CLI v2, and credentials for the target account.
- AWS CDK bootstrapped in the target account and region. `CDK_DEFAULT_ACCOUNT` and `CDK_DEFAULT_REGION` select them, and the region defaults to `eu-west-2`. See [before you deploy](docs/runbook.md#before-you-deploy).
- A DNS zone for `hostname` for Caddy mode, or the Tailscale prerequisites below.

## Deploy Tailscale Serve (recommended)

### Tailscale prerequisites

Complete these in the Tailscale admin console before you deploy:

1. Enable MagicDNS and HTTPS Certificates for the tailnet.
2. Define `tag:opencode-lightsail` under `tagOwners` and grant your users or devices access to `tag:opencode-lightsail` on TCP 443, or on your chosen `tailscaleHttpsPort`. See the [policy example](docs/runbook.md#prerequisites).
3. Create an auth key for `tag:opencode-lightsail`. Use a preauthorized, non-ephemeral key with a short expiry, single-use preferred. Save it locally as a secret file such as `tailscale-auth.key` with mode `0600`.

`tailscaleHostname` must be a lowercase MagicDNS FQDN like `box.tail1234.ts.net`, with one device label and your tailnet suffix. Do not include a scheme or trailing dot.

Never put the auth key in CDK context or commit it. The key is read only from the private bucket object `tailscale/<InstanceName>/auth-key`.

### 1. Deploy the stack

```bash
pnpm install
pnpm deploy --profile <profile> \
  -c exposure=tailscale -c tailscaleHostname=<device>.<tailnet>.ts.net
```

`tailscaleAccess` defaults to `serve`. Tailscale mode requires `dnsMode=manual` and rejects `dnsMode=route53` and `tlsMode=http`. The stack outputs `Hostname` and `OpenCodeUrl` show the intended endpoint. They are not live until `apply` succeeds.

### 2. Upload the auth key and apply

Fresh deployments are two-step because the bucket does not exist until the stack deploys. First boot runs `apply` and exits with a missing-key message. This is expected: SSH, loopback OpenCode, and cron stay up. Wait for bootstrap to finish or fail before you run `apply` manually:

```bash
# Wait for bootstrap to finish or fail
ssh -i ~/.ssh/LightsailDefaultKey-<region>.pem ubuntu@<PublicIp> \
  'sudo tail -n 200 /var/log/opencode-bootstrap.log'

# Upload the key to the exact per-instance object path
aws s3 cp tailscale-auth.key \
  s3://<BucketName>/tailscale/<InstanceName>/auth-key --region <region>

# Run apply and check status
ssh -i ~/.ssh/LightsailDefaultKey-<region>.pem ubuntu@<PublicIp> \
  'sudo /opt/opencode/bin/tailscale-setup.sh apply && sudo /opt/opencode/bin/tailscale-setup.sh status'

# After success, delete the bucket object and revoke the old key in the admin console
aws s3 rm s3://<BucketName>/tailscale/<InstanceName>/auth-key --region <region>
```

If a retained or imported bucket already exists, import it with `pnpm cdk deploy --import-existing-resources --profile <profile>` and upload the key before you deploy. First boot can then finish unattended. See [bucket access and existing buckets](docs/runbook.md#bucket-access-and-existing-buckets).

`tailscale-setup.sh` never deletes the bucket object. Deleting an auth key does not deauthorize the node. Delete the Tailscale device in the admin console to revoke node access.

### 3. Verify access

From a granted tailnet device, open `OpenCodeUrl`. Check the firewall and endpoint:

```bash
aws lightsail get-instance-port-states --instance-name <InstanceName> --region <region>
curl -fsS https://<Hostname>
```

The firewall should open only TCP 22. The HTTPS endpoint should reach the OpenCode sign-in page. Ungranted tailnet devices and public clients are denied. After `apply`, the login MOTD prints the URL and client commands. For identity, certificate, and handler checks, see [verify Tailscale Serve or Funnel](docs/runbook.md#verify-tailscale-serve-or-funnel).

## Deploy Tailscale Funnel

**Funnel is public.** Anyone with the URL can reach OpenCode over the public internet. Tailnet grants do not protect a Funnel endpoint. OpenCode authentication is the only application gate. Use Funnel only when public access is required.

Funnel requires the `funnel` node attribute and admin enablement in the Tailscale admin console. `--yes` cannot grant admin approval. The port must be `443`, `8443`, or `10000`. `OpenCodeUrl` includes the port when it is not `443`.

```bash
pnpm deploy --profile <profile> \
  -c exposure=tailscale -c tailscaleHostname=<device>.<tailnet>.ts.net \
  -c tailscaleAccess=funnel -c tailscaleHttpsPort=8443
```

Follow the same upload, apply, and verification steps as Tailscale Serve. The MOTD prints a public warning while Funnel is active.

## Deploy Caddy (fallback)

`exposure=caddy` is the stack default when you omit `exposure`.

```bash
pnpm install
pnpm deploy --profile <profile> -c hostname=<your-domain>
```

Read the stack outputs: `PublicIp`, `Hostname`, `InstanceName`, `OpenCodeUrl`, and `BucketName`.

Point DNS at the static IP. In the default `manual` DNS mode, create an `A` record for `Hostname` with value `PublicIp`. For Cloudflare, use DNS only (grey cloud). Caddy needs port 80 for Let's Encrypt HTTP-01 validation.

With `dnsMode=route53` and `hostedZoneId`, CDK creates the `A` record in your hosted zone. With `tlsMode=http`, Caddy serves plain HTTP on port 80 for testing or trusted networks only.

Wait for bootstrap to finish, then verify HTTPS after DNS resolves:

```bash
curl -I http://<Hostname>
curl -I https://<Hostname>
```

HTTP redirects to HTTPS and HTTPS returns a valid certificate. Caddy adds no authentication layer. OpenCode auth is the only gate. Bootstrap logs are at `/var/log/opencode-bootstrap.log`. See [DNS and TLS modes](docs/runbook.md#dns-and-tls-modes-caddy-exposure-only).

## First login

```bash
ssh -i ~/.ssh/LightsailDefaultKey-<region>.pem ubuntu@<PublicIp>
sudo cat /opt/opencode/secrets.env
```

The MOTD prints the OpenCode URL, server password, service status, workspace path, pairing command, and TUI command. In Tailscale mode, the MOTD shows upload and apply instructions instead of a URL until `apply` succeeds. In Funnel mode it adds the public warning.

Open `OpenCodeUrl` and sign in with `OPENCODE_PASSWORD`. Keep `secrets.env`, bucket objects, and auth keys out of version control.

## Connect clients

Sign in from a browser with the URL and password. To create a one-time pairing link on the instance as `ubuntu`, or connect a local TUI:

```bash
# On the instance
opencode pair --url <OpenCodeUrl>

# On your machine
OPENCODE_PASSWORD='<password>' opencode --server <OpenCodeUrl>
```

Serve mode requires the client device to have tailnet access. Funnel mode works from anywhere. See [connect and inspect](docs/runbook.md#connect-and-inspect) and the [OpenCode web docs](https://opencode.ai/docs/cli/web/).

## Update OpenCode

```bash
sudo /opt/opencode/bin/update.sh
sudo /opt/opencode/bin/update.sh 2.6.4
```

Without an argument, the script installs the latest release. With an argument, it installs that version. You can also update in-app from the context menu. Updating restarts `opencode.service` only. Caddy or Tailscale Serve/Funnel continues to proxy the loopback server.

## Teardown

```bash
# Optional final backup on the instance
sudo /opt/opencode/bin/backup-sync.sh

# Tailscale cleanup on a reachable instance
sudo /opt/opencode/bin/tailscale-setup.sh remove
sudo tailscale logout
aws s3 rm s3://<BucketName>/tailscale/<InstanceName>/auth-key --region <region>

# Destroy the stack
pnpm destroy --profile <profile>
```

`pnpm destroy` removes the instance, static IP, DNS record, and AutoSnapshots. It retains the private bucket with `secrets.env`, backups, and any auth key object. The bucket continues to bill until you delete it. Stack destroy does not delete the Tailscale device or bucket objects. Also delete or deauthorize the Tailscale device and revoke keys in the admin console. Never use `tailscale serve reset` or `tailscale funnel reset`.

To redeploy with retained data, see [teardown and redeploy](docs/runbook.md#teardown-and-redeploy). To delete the bucket permanently, including `secrets.env`, backups, and any auth key object:

```bash
aws s3 rm s3://<BucketName> --recursive --region eu-west-2
aws lightsail delete-bucket --bucket-name <BucketName> --force-delete --region eu-west-2
```

## Configuration reference

Every key has a default. Override any key with `-c key=value`. For validation rules and examples, see the [runbook configuration reference](docs/runbook.md#configuration-reference).

| Key                   | Default                        | Purpose                                                                                |
| --------------------- | ------------------------------ | -------------------------------------------------------------------------------------- |
| `hostname`            | `opencode.example.com`         | Public FQDN for Caddy mode. Ignored by Tailscale outputs and assets.                   |
| `instanceName`        | `opencode-lightsail`           | Lightsail resource name prefix and Tailscale key object path segment.                  |
| `bundleId`            | `medium_3_0`                   | Instance size. Changing it replaces the instance.                                      |
| `blueprintId`         | `ubuntu_24_04`                 | OS image. Changing it replaces the instance.                                           |
| `availabilityZone`    | `<region>a`                    | Availability zone in the resolved region.                                              |
| `opencodeVersion`     | `2.6.4`                        | Pinned OpenCode version for first boot.                                                |
| `dnsMode`             | `manual`                       | Caddy only. `route53` creates an `A` record. Rejected with Tailscale exposure.         |
| `tlsMode`             | `auto`                         | Caddy only. `auto` uses automatic HTTPS. `http` serves plain HTTP on port 80.          |
| `hostedZoneId`        | none                           | Required for `dnsMode=route53`. Route 53 hosted zone ID.                               |
| `recordName`          | `<hostname>`                   | Optional Route 53 record FQDN for `route53` mode.                                      |
| `bucketName`          | `opencode-lightsail-<account>` | Private retained bucket for secrets, backups, and the optional auth key object.        |
| `backupRetentionDays` | `30`                           | Days to keep local and bucket backups. Range 1 to 3650.                                |
| `exposure`            | `caddy`                        | `caddy` for public Caddy. `tailscale` for Serve or Funnel.                             |
| `tailscaleHostname`   | none                           | Required with `exposure=tailscale`. MagicDNS FQDN in `<device>.<tailnet>.ts.net` form. |
| `tailscaleAccess`     | `serve`                        | `serve` for tailnet-only HTTPS. `funnel` for public HTTPS.                             |
| `tailscaleHttpsPort`  | `443`                          | `443`, `8443`, or `10000` for Serve and Funnel, and for `OpenCodeUrl` when not `443`.  |

There is no auth-key context key. `tailscaleAuthKey` and other unknown keys are ignored. Upload the auth key only to the bucket object.

Changing `exposure`, `tailscaleHostname`, `tailscaleAccess`, `tailscaleHttpsPort`, `bundleId`, or `blueprintId` changes user data and replaces the instance. Run a final backup, run `tailscale-setup.sh remove` on the old instance if reachable, and delete or deauthorize the old Tailscale device before you replace it. To rotate the auth key without replacement, upload a new key and run `sudo /opt/opencode/bin/tailscale-setup.sh apply --reauth`.

## Documentation

- [Runbook](docs/runbook.md): full deploy steps, verification, diagnostics, backups and restore, password rotation, mode changes, and teardown.
- [Architecture](docs/architecture.md): stack layout, request path, trust boundaries, first boot, and setup internals.
