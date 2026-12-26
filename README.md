# OpenCode on AWS Lightsail

CDK stack to deploy a persistent [OpenCode](https://opencode.ai) server on one AWS Lightsail instance. Browser and terminal clients connect over HTTPS while sessions, tools, and shell commands keep running on the instance.

By default, Caddy is the public entry point. Optional `exposure=tailscale` replaces Caddy with Tailscale Serve (tailnet-only HTTPS) or explicit Tailscale Funnel (public HTTPS) while OpenCode stays on `127.0.0.1:49374`.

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

With the default `exposure=caddy`, Caddy terminates TLS, redirects HTTP to HTTPS, and proxies WebSocket and SSE traffic to OpenCode on `127.0.0.1:49374`. With `exposure=tailscale`, Caddy is not installed, inbound public TCP is restricted to SSH 22, and Tailscale Serve or Funnel proxies the same loopback OpenCode server over HTTPS.

## Exposure modes

|                            | `exposure=caddy` (default)                  | `exposure=tailscale`, `tailscaleAccess=serve`              | `exposure=tailscale`, `tailscaleAccess=funnel` |
| -------------------------- | ------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------- |
| Entry point                | Caddy on public TCP 80/443                  | Tailscale Serve on tailnet HTTPS                           | Tailscale Funnel on public HTTPS               |
| Lightsail inbound TCP      | 22, 80, 443                                 | 22 only                                                    | 22 only                                        |
| OpenCode bind              | `127.0.0.1:49374`                           | `127.0.0.1:49374`                                          | `127.0.0.1:49374`                              |
| Caddy installed/configured | Yes                                         | No                                                         | No                                             |
| Tailscale installed        | No                                          | Yes (>=1.52.0)                                             | Yes (>=1.52.0)                                 |
| Public URL                 | `https://<hostname>` or `http://<PublicIp>` | `https://<tailscaleHostname>` or with `:port`              | Same URL; publicly reachable                   |
| Access control             | OpenCode auth                               | Tailnet grants/ACLs + OpenCode auth                        | Anyone with URL + OpenCode auth                |
| DNS mode                   | `manual` or `route53`                       | `manual` only; `route53` rejected                          | `manual` only; `route53` rejected              |
| TLS                        | Caddy automatic HTTPS, or `tlsMode=http`    | Tailscale HTTPS certs; `tlsMode=http` rejected             | Tailscale HTTPS certs; `tlsMode=http` rejected |
| Stack outputs              | Existing five                               | Existing five; `Hostname`/`OpenCodeUrl` use Tailscale FQDN | Same                                           |

A fresh Tailscale deployment is intentionally two-step. Until the operator uploads the auth key and runs `sudo /opt/opencode/bin/tailscale-setup.sh apply`, SSH works and OpenCode runs on loopback, but Serve is not registered and the MOTD does not print a dead URL. Stack outputs `Hostname` and `OpenCodeUrl` describe the intended endpoint and become live after `apply`. If a retained bucket already exists, upload the key to `s3://<BucketName>/tailscale/<InstanceName>/auth-key` before deploying.

## Requirements

- Node.js 24 and pnpm 11.
- AWS CLI v2 with credentials for the target AWS account.
- AWS CDK bootstrapped in the target account and region.
- A DNS zone for `hostname` (**Caddy mode only**; Tailscale exposure uses MagicDNS and the Tailscale Funnel public DNS name, and requires `dnsMode=manual`).
- For optional Tailscale exposure: Tailscale prerequisites below, including a tagged auth key. No Tailscale auth key is provided through CDK context.

## Deploy

Every setting has a default. Override any key with `-c key=value`; the [configuration reference](#configuration-reference) lists all context keys and deploy modes. A fresh deployment creates the Lightsail stack, the instance, and the retained private bucket.

This section deploys the default Caddy exposure. For Tailscale exposure, see [Tailscale exposure (optional)](#tailscale-exposure-optional).

### 1. Install dependencies and deploy

Set `hostname` to your domain.

```bash
pnpm install
pnpm deploy --profile <profile> -c hostname=<your-domain>
```

### 2. Point DNS at the static IP (Caddy default only)

Skip this section for Tailscale exposure.

Read the stack outputs. The deploy prints `PublicIp`, `Hostname`, `InstanceName`, `OpenCodeUrl`, and `BucketName`.

In the default `manual` DNS mode, create an `A` record for `Hostname` that points to `PublicIp`. For Cloudflare, keep the record DNS-only (grey cloud). Caddy needs port 80 for Let's Encrypt HTTP-01 validation.

With `dnsMode=route53`, CDK creates the `A` record in your hosted zone. With `tlsMode=http`, the stack serves plain HTTP on port 80 without TLS or hostname validation. Use `tlsMode=http` only for no-domain testing or trusted networks. `dnsMode=route53` and `tlsMode=http` are Caddy-only and are rejected when `exposure=tailscale`.

### 3. Verify HTTPS (Caddy default only)

Caddy obtains a certificate after DNS resolves to the static IP. Bootstrap must finish before the server is healthy.

```bash
curl -I http://<Hostname>
curl -I https://<Hostname>
```

The HTTP request redirects to HTTPS. The HTTPS request returns a valid certificate response. Bootstrap logs are at `/var/log/opencode-bootstrap.log` on the instance.

## Tailscale exposure (optional)

Set `-c exposure=tailscale` to remove Caddy and expose the loopback OpenCode server through Tailscale Serve (default) or explicit Tailscale Funnel. Caddy remains the default. Tailscale mode creates no new AWS resource types (no Lambda, IAM role, or custom resource), opens only inbound TCP 22 on the instance firewall, and rejects `dnsMode=route53` and `tlsMode=http`. Route 53, DNS, and Caddy TLS guidance above is Caddy-only; Tailscale mode creates no Route 53 record and uses Tailscale HTTPS certificates instead of Caddy/Let's Encrypt HTTP-01.

The stack does not change tailnet policy. It does not create ACLs, grants, `tagOwners`, or Funnel node attributes, does not perform OAuth client enrollment (tagged auth keys only), and does not support Headscale or custom Tailscale login servers.

### Tailscale prerequisites

Complete these in the Tailscale admin console before deploying or applying:

1. **MagicDNS and HTTPS Certificates:** enable MagicDNS and HTTPS Certificates for the tailnet. The configured `tailscaleHostname` must be a lowercase MagicDNS FQDN `<single-device-label>.<tailnet>.ts.net` matching the tailnet's MagicDNS suffix, with no scheme or trailing dot. `tailscale-setup.sh apply` checks that Tailscale's `CertDomains` covers this hostname before registering Serve or Funnel.
2. **Tag and tag owners:** define the tag `tag:opencode-lightsail` and who may assign it. The enrolled node must carry this tag; verification fails on a missing or wrong tag. Illustrative policy fragment:

   ```json
   "tagOwners": {
     "tag:opencode-lightsail": ["autogroup:admin"]
   }
   ```

3. **Tailnet access (Serve):** grant intended tailnet users or devices access to `tag:opencode-lightsail` on the configured HTTPS port. Serve is not reachable by tailnet devices that lack a matching ACL/grant. Illustrative grants fragment:

   ```json
   "grants": [
     {
       "src": ["group:opencode-users"],
       "dst": ["tag:opencode-lightsail"],
       "ip": ["tcp:443"]
     }
   ]
   ```

   Use `tcp:<port>` for `tailscaleHttpsPort` when it is not `443`. Replace the group with your own users or devices per your tailnet policy.

4. **Funnel prerequisites (Funnel only):** Funnel additionally requires the `funnel` node attribute for the node/tag and tailnet/admin enablement. Add the node attribute in your tailnet policy (admin/owner role required); for example:

   ```json
   "nodeAttrs": [
     { "target": ["tag:opencode-lightsail"], "attr": ["funnel"] }
   ]
   ```

   `tailscale-setup.sh` passes `--yes` to suppress local CLI prompts only; it cannot grant admin node-attribute approval. If the command succeeds but `AllowFunnel` stays false, `apply` fails without recording state and prints the prerequisites and public-access warning.

5. **Tagged auth key:** in the Tailscale admin console, create an auth key tagged `tag:opencode-lightsail`, preauthorized, non-ephemeral, single-use preferred, with a short expiry. Save the key to a local secret file such as `tailscale-auth.key`. There is no `tailscaleAuthKey` CDK context key; unknown context keys are ignored and never read. The key is delivered only through the private bucket object below.

Fresh Tailscale deployments are two-step because the bucket and object do not exist until the stack is created. With an existing retained or imported bucket, upload the key object before deploying so first boot can complete unattended.

### Deploy with Tailscale Serve

This deploys a tailnet-only HTTPS endpoint; `dnsMode` defaults to `manual` and `tlsMode` defaults to `auto` (accepted but unused by Tailscale):

```bash
pnpm deploy --profile <profile> \
  -c exposure=tailscale -c tailscaleHostname=box.tail1234.ts.net
```

### Deploy with Tailscale Funnel

Funnel makes OpenCode publicly reachable; see [Funnel warning and performance](#funnel-warning-and-performance). Port must be `443`, `8443`, or `10000`; `OpenCodeUrl` includes a non-443 port:

```bash
pnpm deploy --profile <profile> \
  -c exposure=tailscale -c tailscaleHostname=box.tail1234.ts.net \
  -c tailscaleAccess=funnel -c tailscaleHttpsPort=8443
```

### Fresh Tailscale deploy: upload key and apply

For a fresh bucket:

1. Deploy the stack. First boot installs and starts OpenCode, fetches secrets, enables and restarts cron for backups, then runs `tailscale-setup.sh apply`. With no auth key object yet, expect `apply` and bootstrap to fail with the missing-key message. Wait for first boot to reach completion or failure in `/var/log/opencode-bootstrap.log` before uploading and applying; do not rely on SSH availability alone. OpenCode is healthy on loopback and cron is enabled while Tailscale is unconfigured. Before `apply`, SSH works and the login MOTD prints upload/apply instructions instead of a dead URL.
2. Upload the key to the exact per-instance object path:

   ```bash
   aws s3 cp tailscale-auth.key \
     s3://<BucketName>/tailscale/<InstanceName>/auth-key --region <region>
   ```

3. SSH to the instance and run `apply`, then check status:

   ```bash
   ssh -i ~/.ssh/LightsailDefaultKey-<region>.pem ubuntu@<PublicIp>
   sudo /opt/opencode/bin/tailscale-setup.sh apply
   sudo /opt/opencode/bin/tailscale-setup.sh status
   ```

   `apply` and `remove` require root and take an exclusive non-blocking lock on `/run/opencode-tailscale.lock`; a concurrent command fails with `another tailscale-setup command is running; wait for it to finish`. `status` is read-only and unlocked; with `sudo` it prints the owned handler state JSON (empty when none is recorded). Wait for bootstrap to finish or fail before running manual `apply` to avoid competing with the first-boot apply.

With an existing retained bucket, import it into the stack first and upload the key to `s3://<BucketName>/tailscale/<InstanceName>/auth-key` before deploying. First boot's `apply` then runs unattended. If the bucket access has not propagated or this is a replacement instance, grant access manually promptly:

```bash
aws lightsail set-resource-access-for-bucket \
  --bucket-name <BucketName> --resource-name <InstanceName> \
  --access allow --region <region>
```

`tailscale-setup.sh` retries `AccessDenied` on the auth key object with 40 attempts 15 seconds apart and prints this grant command on timeout. A missing object (404) fails immediately with the upload command and `apply` instructions.

After successful enrollment or rotation, delete the bucket object and revoke the old key in the Tailscale admin console:

```bash
aws s3 rm s3://<BucketName>/tailscale/<InstanceName>/auth-key --region <region>
```

The script never deletes the bucket object, and deleting an auth key does not deauthorize an existing node; delete the Tailscale device in the admin console to revoke node access.

### Verify Tailscale exposure

Check the firewall shows only TCP 22 open:

```bash
aws lightsail get-instance-port-states --instance-name <InstanceName> --region <region>
```

Check Tailscale node identity, certificate domains, Serve/Funnel handler, and owned state on the instance:

```bash
ssh -i ~/.ssh/LightsailDefaultKey-<region>.pem ubuntu@<PublicIp> \
  'sudo tailscale status --json | jq "{BackendState, DNSName: .Self.DNSName, Tags: .Self.Tags, CertDomains}"'
ssh -i ~/.ssh/LightsailDefaultKey-<region>.pem ubuntu@<PublicIp> \
  'sudo tailscale serve status --json; sudo cat /opt/opencode/tailscale-serve.state'
sudo /opt/opencode/bin/tailscale-setup.sh status
```

Expected state:

- `BackendState` is `Running`, `DNSName` matches `tailscaleHostname` (ignoring the trailing dot), `Tags` contains `tag:opencode-lightsail`, `CertDomains` covers `tailscaleHostname`, and MagicDNS is enabled for the tailnet suffix.
- `tailscale serve status --json` shows the handler for `<tailscaleHostname>:<port>` with `/` proxying to `http://127.0.0.1:49374` and HTTPS TCP enabled; for Funnel, `AllowFunnel` is true for the hostport.
- `/opt/opencode/tailscale-serve.state` is root-owned mode `0600` and records version, hostname, hostport, port, access, and target.
- From a granted tailnet device, `curl -fsS https://<Hostname>` reaches OpenCode; ungranted tailnet devices and public clients are denied in Serve mode. In Funnel mode, public clients reach the URL and the MOTD/logs print the Funnel warning.
- The login MOTD shows the URL and pairing/TUI commands only after state and live status match; otherwise it prints `Tailscale Serve not configured` with the upload and `apply` instructions (no dead URL).

### Funnel warning and performance

**Funnel warning:** Funnel exposes the OpenCode server to anyone with the URL over public HTTPS. Tailnet grants do not make a Funnel handler private. OpenCode's own authentication is the only application gate; Tailscale advises against Funnel for sensitive data. Funnel requires MagicDNS, HTTPS Certificates, and the `funnel` node attribute/admin enablement, and `--yes` cannot approve admin policy. Turning Funnel off requires deliberate configuration/removal; `tailscale-setup.sh` never silently makes a public handler private.

**Performance:** Tailscale Serve uses the tailnet path (direct WireGuard when NAT traversal succeeds, or DERP relay when it does not); Funnel is relayed through Tailscale's public ingress rather than the instance's static IP. Latency, throughput, streaming/SSE behavior, and any Tailscale Funnel limits can differ from direct Caddy ingress. Verify performance for your workload, especially long-lived WebSocket/SSE sessions and large transfers. There is no benchmark automation; treat performance validation as an operator check.

### Auth key lifecycle and rotation

- The auth key is stored only in the private bucket at `s3://<BucketName>/tailscale/<InstanceName>/auth-key` (the object key is `tailscale/<InstanceName>/auth-key`, per-instance to avoid collisions in the shared default bucket). It is never written to `secrets.env`, CDK context, the CloudFormation template, user data, outputs, MOTD, or backups.
- During `apply`, `tailscale-setup.sh` reads the key only when the node is not `Running` or when `--reauth` is supplied. An already `Running` node without `--reauth` is verified without touching S3. The key is fetched into a root-only `0700` temp directory under `/run`, with staging and key files mode `0600` under `umask 077`, stripped of CR/LF, passed to `tailscale up --auth-key="file:<path>"` as a file path, and removed/shredded on exit. Key material is never logged or placed in command-line arguments.
- Rotation: upload a fresh tagged key to the same object path, run `sudo /opt/opencode/bin/tailscale-setup.sh apply --reauth` on the instance (forces reauthentication; `--force-reauth`), verify the node and handler, then delete the bucket object and revoke the old key in the admin console. No automatic rotation exists. Deleting the object does not deauthorize the enrolled node; delete the device in the admin console to revoke node access.

### Serve ownership, collisions, and removal

`tailscale-setup.sh` owns only the handler recorded for this deployment and never runs `tailscale serve reset`, `tailscale funnel reset`, or legacy `--reset`. It preserves handlers on other hosts and ports. Before mutating, it normalizes `tailscale serve status --json` (missing/null `Web`, `TCP`, `AllowFunnel` become empty objects) and validates the state file against desired config; malformed or mismatched state makes `apply` or `remove` refuse, print state/live status, and leave everything untouched.

`apply` refuses rather than overwriting on:

- another Web listener on the configured port (`tailscaleHttpsPort=8443` or `10000` is the documented workaround after deleting the old device; never reset unrelated handlers);
- a non-HTTPS or orphan TCP occupant on the configured port;
- handler drift, missing HTTPS TCP state, or a live public Funnel handler when desired access is `serve`.

Commands are run with `timeout 90` and use `tailscale serve --bg --yes --https=<port> http://127.0.0.1:49374` or `tailscale funnel --bg --yes --https=<port> http://127.0.0.1:49374`; state is written only after live handler and visibility checks pass.

`remove` validates the recorded state and live handler/visibility, runs only `tailscale serve --https=<port> off` or `tailscale funnel --https=<port> off` for the owned handler, verifies it is gone, and deletes the state file. It does not stop or disable `tailscaled`, uninstall Tailscale, or touch unrelated handlers. With no recorded state it prints `no owned Tailscale Serve handler recorded` and exits 0. Refusals never mutate state or handlers; inspect `tailscale serve status --json` and `/opt/opencode/tailscale-serve.state` and resolve drift manually without resetting the node.

### Rollback and teardown notes

**Switching Tailscale -> Caddy (rollback):** run a final backup on the instance, then `sudo /opt/opencode/bin/tailscale-setup.sh remove` if reachable (otherwise inspect status and delete only the owned handler manually; never reset). Optionally run `tailscale logout` and delete the old Tailscale device in the admin console so it cannot conflict with future names. Deploy Caddy with `-c exposure=caddy` and Caddy context (`hostname`, optional `dnsMode=route53`/`hostedZoneId`/`recordName`, optional `tlsMode=auto|http`). Explicitly drop `-c tailscaleAccess=funnel` (funnel with caddy is rejected) and omit `tailscaleHostname`/`tailscaleHttpsPort` for clarity (valid hostname/port are accepted and ignored under caddy). The change replaces the instance, reopens inbound TCP 22/80/443, and removes Tailscale-only user data. Grant bucket access manually promptly, restore OpenCode state from bucket backups if needed, and update manual DNS `A` records to the new `PublicIp` (Route 53 mode manages its record). Delete the old auth key object and revoke keys/devices. Tailscale config changes (`tailscaleHostname`, `tailscaleAccess`, `tailscaleHttpsPort`) also change user data and replace the instance; run a final backup first and delete/deauthorize the old Tailscale device (or choose a new hostname) before replacement.

**Teardown:** `pnpm destroy` removes the instance, static IP, DNS record, and AutoSnapshots but retains the bucket, including any `tailscale/<InstanceName>/auth-key` object. Stack destroy does not delete the Tailscale device or bucket key objects. If reachable, run `remove` first; delete the auth key object, delete/deauthorize the Tailscale device, and revoke auth keys in the admin console. Deleting the retained bucket recursively deletes the key object along with secrets and backups.

## First login

Connect over SSH:

```bash
ssh -i ~/.ssh/LightsailDefaultKey-eu-west-2.pem ubuntu@<PublicIp>
```

The login prints the MOTD with the OpenCode URL, server password, service status, workspace path, pairing command, and TUI command. In Caddy mode it reports `opencode.service` and `caddy.service`; in Tailscale mode it reports `opencode.service` and `tailscaled.service`, and before `apply` shows upload/apply instructions instead of a dead URL. After `apply`, the URL and commands appear, with a Funnel public warning when applicable.

Read the server password:

```bash
sudo cat /opt/opencode/secrets.env
```

Open `OpenCodeUrl` and sign in with `OPENCODE_PASSWORD`. In Tailscale mode, wait until `apply` has configured the handler; stack outputs describe the intended endpoint before then.

## Connect clients

See the [OpenCode web docs](https://opencode.ai/docs/cli/web/).

## Update OpenCode

Run the update script on the instance as root. Without an argument, it installs the latest release. With an argument, it installs that version:

```bash
sudo /opt/opencode/bin/update.sh
sudo /opt/opencode/bin/update.sh 2.6.4
```

Alternatively, you can update OpenCode in-app from the context menu. Updating restarts OpenCode only; Caddy or Tailscale Serve/Funnel continues proxying the loopback server.

## Teardown

To destroy the stack:

```bash
pnpm destroy --profile <profile>
```

The private bucket stays retained and continues to bill until you explicitly delete it. In Tailscale mode, first run `remove` on a reachable instance, then delete the auth key object with `aws s3 rm s3://<BucketName>/tailscale/<InstanceName>/auth-key --region <region>`, delete/deauthorize the Tailscale device, and revoke auth keys in the Tailscale admin console. `pnpm destroy` does not delete the tailnet node or bucket objects. To delete the bucket permanently (including any auth key object, `secrets.env`, and backups):

```bash
aws s3 rm s3://<BucketName> --recursive --region eu-west-2
aws lightsail delete-bucket --bucket-name <BucketName> --force-delete --region eu-west-2
```

## Configuration reference

Every setting has a default. Override any key with `-c key=value`. Keys marked Caddy-only are validated but ignored for Tailscale outputs/assets unless noted; Tailscale mode rejects `dnsMode=route53` and `tlsMode=http`.

| Key                   | Default                        | Purpose                                                                                                                                                                                                              |
| --------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hostname`            | `opencode.example.com`         | Public FQDN for Caddy mode (validated in all modes; unused by Tailscale outputs/assets).                                                                                                                             |
| `instanceName`        | `opencode-lightsail`           | Lightsail resource name prefix; also names the Tailscale key object path segment.                                                                                                                                    |
| `bundleId`            | `medium_3_0`                   | Instance size. Changing it replaces the instance.                                                                                                                                                                    |
| `blueprintId`         | `ubuntu_24_04`                 | OS image. Changing it replaces the instance.                                                                                                                                                                         |
| `availabilityZone`    | `<region>a`                    | Availability zone in the resolved region.                                                                                                                                                                            |
| `opencodeVersion`     | `2.6.4`                        | Pinned OpenCode version installed at first boot.                                                                                                                                                                     |
| `dnsMode`             | `manual`                       | Caddy-only `route53` creates an A record; rejected with `exposure=tailscale` (must be `manual`).                                                                                                                     |
| `tlsMode`             | `auto`                         | Caddy-only `auto` enables Caddy automatic HTTPS for `hostname`; `http` serves plain HTTP on port 80; rejected with `exposure=tailscale`.                                                                             |
| `hostedZoneId`        | none                           | Required when `dnsMode=route53` (Caddy-only); Route 53 hosted zone ID. Validated in all modes.                                                                                                                       |
| `recordName`          | `<hostname>`                   | Optional Route 53 record FQDN. Used only in `route53` mode (Caddy-only); validated in all modes.                                                                                                                     |
| `bucketName`          | `opencode-lightsail-<account>` | Private retained bucket in `OpenCodeLightsail`; independent of `instanceName`. Also holds the optional Tailscale auth key object at `tailscale/<InstanceName>/auth-key`.                                             |
| `backupRetentionDays` | `30`                           | Days to keep local and bucket backups. Accepts an integer from 1 to 3650.                                                                                                                                            |
| `exposure`            | `caddy`                        | `caddy` exposes public TCP 80/443; `tailscale` exposes loopback OpenCode through Tailscale Serve/Funnel and opens inbound TCP 22 only.                                                                               |
| `tailscaleHostname`   | none                           | Required when `exposure=tailscale`. Tailscale MagicDNS FQDN like `box.tail1234.ts.net` (lowercase single device label + tailnet suffix + `.ts.net`, no scheme or trailing dot). Validated and ignored under `caddy`. |
| `tailscaleAccess`     | `serve`                        | `serve` (tailnet-only HTTPS) or `funnel` (public HTTPS). `funnel` is rejected under `caddy`; `serve` is accepted and ignored under `caddy`.                                                                          |
| `tailscaleHttpsPort`  | `443`                          | `443`, `8443`, or `10000` (integer or all-digit string). Port for Serve/Funnel HTTPS listener and `OpenCodeUrl` when non-443; ignored under `caddy`.                                                                 |

There is no auth-key CDK context key. `loadConfig` reads only the keys above; unknown context such as `tailscaleAuthKey` is ignored and never stored. Put the Tailscale auth key only in the bucket object. Changing `exposure`, `tailscaleHostname`, `tailscaleAccess`, or `tailscaleHttpsPort` changes user data and replaces the instance; run a final backup and delete/deauthorize the old Tailscale device (or choose a new hostname) before replacement. Auth-key rotation does not change user data; use `apply --reauth` on the existing instance.

## Cost breakdown

Tailscale mode uses the same AWS resources and no new AWS resource types; Tailscale itself is billed separately by Tailscale, not AWS.

| Resource           | Default configuration                                           | USD / month |
| ------------------ | --------------------------------------------------------------- | ----------- |
| Lightsail instance | `medium_3_0`: 2 vCPU, 4 GB RAM, 80 GB SSD, 4 TB transfer        | $24         |
| Lightsail bucket   | `small_1_0`: 5 GB storage, 25 GB transfer, private and retained | $1          |
| Static IP          | One IPv4                                                        | $0          |
| AutoSnapshots      | Daily x 7-day window                                            | ~$0         |
| **Total**          |                                                                 | **$25+**    |

See [Lightsail pricing page](https://aws.amazon.com/lightsail/pricing/).

## FAQ: How do I redeploy with sessions retained?

Import the retained bucket into the new stack before deploying. If the Lightsail stack already exists, use `pnpm cdk import` instead of `--import-existing-resources`.

```bash
pnpm cdk deploy --import-existing-resources --profile <profile>
pnpm deploy --profile <profile> -c hostname=<your-domain>
pnpm diff --profile <profile>
```

Then restore OpenCode sessions and configuration manually from the bucket backups with [Restore state from bucket backups](docs/runbook.md#restore-state-from-bucket-backups). In Tailscale mode, also upload a fresh tagged auth key to `s3://<BucketName>/tailscale/<InstanceName>/auth-key` (before deploy if the bucket already exists), delete/deauthorize any old Tailscale device if reusing `tailscaleHostname`, and run `sudo /opt/opencode/bin/tailscale-setup.sh apply` if first boot could not complete it.

## Documentation

- [Runbook](docs/runbook.md)
- [Architecture](docs/architecture.md)
