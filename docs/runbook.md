# Runbook

Use this runbook to deploy, inspect, back up, restore, update, and destroy a deployment. Run commands on the instance through SSH unless a step says otherwise. Replace placeholders such as `<PublicIp>`, `<Hostname>`, and `<BucketName>` with your stack outputs.

## Before you deploy

- Use Node.js 24 and pnpm 11.
- Install AWS CLI v2 with credentials for the target account.
- Set `CDK_DEFAULT_ACCOUNT` to the target account ID. `CDK_DEFAULT_REGION` is optional and defaults to `eu-west-2`.
- Bootstrap CDK in that account and region: `pnpm cdk bootstrap aws://$CDK_DEFAULT_ACCOUNT/${CDK_DEFAULT_REGION:-eu-west-2}`.
- A fresh deployment creates the private Lightsail bucket in the `OpenCodeLightsail` stack. If a retained bucket from an earlier deployment or another prior bucket already exists, import it into `OpenCodeLightsail` first (see [Bucket access and existing buckets](#bucket-access-and-existing-buckets)).
- Get the regional Lightsail default key pair for SSH. Download it from the Lightsail console if needed.
- For the default `exposure=caddy` mode, prepare a DNS zone for `hostname`. Use any provider in manual mode, or a Route 53 hosted zone ID for `dnsMode=route53`.
- For `exposure=tailscale`, prepare the tailnet: enable MagicDNS and HTTPS Certificates, define `tag:opencode-lightsail` with `tagOwners`, grant tailnet access to the chosen HTTPS port, and decide whether Funnel is allowed (see [Tailscale exposure](#tailscale-exposure)). Also create a tagged auth key and store it in an operator-managed Parameter Store SecureString at the default path `/opencode-lightsail/<InstanceName>/tailscale-auth-key` (or your `tailscaleAuthKeyParameterName` override) before deploying. No public DNS record, Route 53 hosted zone, or Caddy setup is used.

## Configure and deploy

### Configuration reference

Every setting has a default. Override any key with `-c key=value`.

| Key                             | Default                                                 | Purpose                                                                                                                                                       |
| ------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hostname`                      | `opencode.example.com`                                  | Public FQDN without scheme for Caddy mode; validated and unused for Tailscale mode.                                                                           |
| `instanceName`                  | `opencode-lightsail`                                    | Lightsail resource name prefix.                                                                                                                               |
| `bundleId`                      | `medium_3_0`                                            | Instance size. Changing it replaces the instance.                                                                                                             |
| `blueprintId`                   | `ubuntu_24_04`                                          | OS image. Changing it replaces the instance.                                                                                                                  |
| `availabilityZone`              | `<region>a`                                             | Availability zone in the resolved region.                                                                                                                     |
| `opencodeVersion`               | `2.6.4`                                                 | Pinned OpenCode version installed at first boot.                                                                                                              |
| `dnsMode`                       | `manual`                                                | `manual` creates no DNS resources. `route53` creates an A record (Caddy mode only).                                                                           |
| `tlsMode`                       | `auto`                                                  | `auto` enables Caddy automatic HTTPS for `hostname`; `http` serves plain HTTP on port 80. Caddy only; `http` is rejected with Tailscale.                      |
| `hostedZoneId`                  | none                                                    | Required when `dnsMode=route53` (Caddy mode only). Route 53 hosted zone ID.                                                                                   |
| `recordName`                    | `<hostname>`                                            | Optional Route 53 record FQDN. Used only in `route53` mode (Caddy mode only).                                                                                 |
| `bucketName`                    | `opencode-lightsail-<account>`                          | Private retained bucket in `OpenCodeLightsail`; independent of `instanceName`.                                                                                |
| `backupRetentionDays`           | `30`                                                    | Days to keep local and bucket backups. Accepts an integer from 1 to 3650.                                                                                     |
| `exposure`                      | `caddy`                                                 | `caddy` uses public Caddy (default); `tailscale` uses Tailscale Serve or Funnel.                                                                              |
| `tailscaleHostname`             | none                                                    | Required when `exposure=tailscale`: MagicDNS FQDN `<device>.<tailnet>.ts.net`.                                                                                |
| `tailscaleAccess`               | `serve`                                                 | `serve` (tailnet HTTPS) or `funnel` (public HTTPS). `funnel` is rejected when `exposure=caddy`.                                                               |
| `tailscaleHttpsPort`            | `443`                                                   | `443`, `8443`, or `10000` for Tailscale Serve/Funnel; ignored for `caddy`.                                                                                    |
| `tailscaleAuthKeyParameterName` | `/opencode-lightsail/<InstanceName>/tailscale-auth-key` | Optional Parameter Store parameter name/path override for the Tailscale auth key SecureString; public name only, never the secret value. Ignored for `caddy`. |

The deployment account comes from `CDK_DEFAULT_ACCOUNT` and is required. The region comes from `CDK_DEFAULT_REGION` and defaults to `eu-west-2`. The availability zone defaults to `<region>a` and must belong to the resolved region.

Additional validation rules:

- `tailscaleHostname` is required when `exposure=tailscale`. It must be lowercase `<single-device-label>.<single-tailnet-label>.ts.net`, matching the tailnet's MagicDNS suffix, with no scheme or trailing dot. It is validated but ignored when `exposure=caddy`.
- `exposure=tailscale` requires `dnsMode=manual` and rejects `tlsMode=http`; `tlsMode` defaults to `auto` and is accepted but unused (Caddy is not installed). `exposure=caddy` rejects `tailscaleAccess=funnel`; other valid Tailscale fields are accepted and ignored. Malformed Tailscale values are rejected in every mode.
- `tailscaleAccess` is `serve` or `funnel`. `tailscaleHttpsPort` accepts only `443`, `8443`, or `10000` (integer or all-digit string). Tailscale Serve/Funnel use the same port.
- `tailscaleAuthKeyParameterName` is optional public configuration naming the Parameter Store SecureString. It must be a valid parameter name/path of letters, digits, `.`, `_`, `-`, and `/` (at most 1011 characters, no empty, `.`, or `..` segments); invalid overrides are rejected during configuration validation. The default is `/opencode-lightsail/<InstanceName>/tailscale-auth-key`. It is validated in every mode and ignored for `caddy`.
- Never put a Tailscale auth key value in CDK context. Only the keys listed above are read; an unknown key such as `tailscaleAuthKey` is ignored. Tailscale deployments automatically read the SecureString with decryption, upload the auth key object first and the setup script object second with a deployment trigger, and fail the deployment with an actionable message naming the parameter if it is missing or unreadable; fresh deployments need no manual bucket upload or SSH `apply`.

The default bucket name is deterministic (`opencode-lightsail-<account>`) and does not change when `instanceName` changes. The single `OpenCodeLightsail` stack creates the instance and the private retained bucket, with declarative `ResourcesReceivingAccess` granting the instance access. `pnpm deploy` deploys the stack for a fresh install. An existing retained bucket must be imported first (see [Bucket access and existing buckets](#bucket-access-and-existing-buckets)).

The deploy prints five outputs in every mode: `PublicIp`, `BucketName`, `Hostname`, `InstanceName`, and `OpenCodeUrl`.

- In default Caddy mode, `Hostname` is `hostname` and `OpenCodeUrl` is `https://<hostname>`. Caddy serves that URL once DNS points the hostname at the static IP. With `-c tlsMode=http`, Caddy serves plain HTTP on port 80 and the stack outputs `OpenCodeUrl = http://<PublicIp>`.
- In Tailscale mode, `Hostname` is `tailscaleHostname` and `OpenCodeUrl` is `https://<tailscaleHostname>`, or `https://<tailscaleHostname>:<tailscaleHttpsPort>` when the port is not 443. These outputs describe the intended endpoint and become live only after the deployment trigger uploads the auth key object and setup script object and first-boot `tailscale-setup.sh apply` succeeds on the instance.
- `PublicIp` remains the SSH and manual-DNS target in both modes.

### Deploy

The CDK CLI populates `CDK_DEFAULT_ACCOUNT` and `CDK_DEFAULT_REGION` from the active profile. Set them in the shell to override the target account or region.

Run the checks and deploy with the defaults:

```bash
pnpm install
pnpm test
pnpm typecheck
pnpm lint
pnpm synth
pnpm deploy --profile <your-profile>
```

Deploy with a hostname override:

```bash
pnpm deploy --profile <your-profile> -c hostname=<your-domain>
```

Deploy without a domain over plain HTTP for temporary testing or trusted networks:

```bash
pnpm deploy --profile <your-profile> -c tlsMode=http
```

Deploy with Route 53 managing the A record in an existing hosted zone:

```bash
pnpm deploy --profile <your-profile> \
  -c dnsMode=route53 -c hostedZoneId=Z1234567890ABC
```

Override the Route 53 record name with a bare FQDN:

```bash
pnpm deploy --profile <your-profile> \
  -c dnsMode=route53 -c hostedZoneId=Z1234567890ABC \
  -c hostname=opencode.example.com -c recordName=opencode.example.com
```

`hostedZoneId` is required when `dnsMode=route53`. In `manual` mode no DNS resources are created, and CDK ignores supplied DNS settings. The Route 53 record points the record name at the stack static IP.

### Bucket access and existing buckets

A fresh `pnpm deploy` creates the private bucket in the single `OpenCodeLightsail` stack with `ResourcesReceivingAccess: [instance.instanceName]`, private `AccessRules`, bundle `small_1_0`, and retain policies. CloudFormation applies the access declaration as the bucket and instance are created, so no manual grant is required. `fetch-secrets.sh` retries while the bucket becomes reachable and access propagates.

If a retained bucket from an earlier deployment or another prior bucket already exists, import it into `OpenCodeLightsail` before deploying:

```bash
pnpm cdk deploy --import-existing-resources --profile <your-profile>
```

Use `pnpm cdk import --profile <your-profile>` instead only when the `OpenCodeLightsail` stack already exists and you are adopting a resource into it. The bucket name must match the configured `bucketName` (default `opencode-lightsail-<account>`), and the stack keeps the bucket with `DeletionPolicy: Retain` and `UpdateReplacePolicy: Retain`.

Import does not validate property values and does not apply template updates. After import, run a follow-up deploy and check drift and bucket access before relying on the instance:

```bash
pnpm deploy --profile <your-profile>
pnpm diff --profile <your-profile>
aws lightsail get-buckets --region eu-west-2
```

Wait for bootstrap and verify access on the instance. If the access declaration did not apply to the imported bucket and bootstrap is still retrying on `AccessDenied`, apply the manual grant in [Resize or replace the instance (optional)](#resize-or-replace-the-instance-optional).

### Update an existing instance after a config change

CloudFormation updates the `AWS::Lightsail::Instance` `UserData` and `Networking.Ports` properties in place. Changing `exposure`, `tailscaleHostname`, `tailscaleAccess`, `tailscaleHttpsPort`, the Tailscale setup script or loader content, or other UserData-rendering config does not replace the instance: the same instance name, static IP, root disk, Workspace, local backups, and Tailscale node state remain. CloudFormation does not rerun cloud-init, user data, or bootstrap on that update. The running instance keeps its old rendered `/usr/local/sbin/opencode-user-data.sh`, `/usr/local/sbin/opencode-bootstrap.sh`, and `/opt/opencode/bin/tailscale-setup.sh` loader/hash expectation and old firewall/service state until the operator syncs the newly rendered files and runs the loader. A bucket setup script with a different SHA-256 is rejected by the old loader until the loader/runtime is synced.

Take a snapshot and run a final backup before changing anything. Deploy the updated stack first, then choose one of these paths:

1. **Update the existing instance in place (recommended):**
   - Extract or render the newly deployed UserData with the exact CDK account, region, and context, and sync the newly rendered loader/user-data/bootstrap files from the deployed stack template to the same paths and modes (at minimum `/usr/local/sbin/opencode-user-data.sh`, `/usr/local/sbin/opencode-bootstrap.sh`, the relevant bootstrap script, and `/opt/opencode/bin/tailscale-setup.sh`; sync changed MOTD/helper/systemd files as needed). Do not rerun the full bootstrap unnecessarily for a config-only update; it is only needed when changing installed-system state that is not covered by the synced files.
   - For a changed Serve/Funnel handler (hostname, access mode, or port), clear the old handler first (`sudo /opt/opencode/bin/tailscale-setup.sh remove` while the old loader/script is valid, or intentionally replace the instance), then sync the new rendered loader and run `sudo /opt/opencode/bin/tailscale-setup.sh apply` (or `apply --reauth` for an already enrolled node when identity/auth changed). `apply` refuses state/handler mismatches and never silently downgrades Funnel to Serve.
   - For a Caddy-to-Tailscale or Tailscale-to-Caddy exposure change, sync the new rendered entry-point files, install/run the Tailscale loader and `apply` (or remove Tailscale and install/start Caddy) for the new mode, and stop/disable the old mode's service. The instance itself, its IP, and its disk are preserved.
   - Verify with the status/health commands below and confirm the deployed firewall port state matches.
2. **Intentionally replace the instance:** use [Resize or replace the instance (optional)](#resize-or-replace-the-instance-optional) when you want a clean first boot instead of syncing files. A replacement runs the new rendered bootstrap automatically, but loses the root disk, Workspace, local backups, and Tailscale node state.

The deployment trigger re-runs when the handler, rendered script, public configuration, parameter name, or rendered UserData changes, and uploads the current Parameter Store value and matching setup script/auth key; changing only the Parameter Store value does not re-run the trigger, and the next actual trigger reads the latest value.

### Resize or replace the instance (optional)

Changing `bundleId` or `blueprintId` in CDK context replaces the Lightsail instance. Changing `instanceName` also replaces the instance (and derives a different Tailscale object path); a deliberate delete/recreate likewise replaces it. These are the intentional-replacement paths. By contrast, changing `exposure`, `bucketName`, `tailscaleHostname`, `tailscaleAccess`, `tailscaleHttpsPort`, the Tailscale setup script or loader content, or other UserData inputs updates the existing instance's `UserData` and `Networking.Ports` in place without replacing it or rerunning bootstrap; use [Update an existing instance after a config change](#update-an-existing-instance-after-a-config-change) or intentionally replace it with one of the replacement changes above. A replacement runs the new bootstrap automatically. CloudFormation still re-runs the deployment trigger and uploads the auth key object then the matching setup script object when that script, the public `tailscaleAuthKeyParameterName`, or rendered config/user data changes; changing only the Parameter Store value does not re-run the trigger, and the next actual trigger reads the latest value. A same-name replacement likely does not re-apply bucket access automatically, so this path is optional and manual.

Before intentionally replacing, snapshot and run a final backup, delete the old Tailscale device in the admin console (or `sudo tailscale logout` then delete it), and plan to restore data afterward; replacement loses the root disk, Workspace, local backups, and Tailscale node state. Grant the new instance bucket access promptly:

```bash
aws lightsail set-resource-access-for-bucket \
  --bucket-name <BucketName> \
  --resource-name <InstanceName> \
  --access allow \
  --region <region>
```

Replace `<region>` with the deployment region, `eu-west-2` by default. Run the command as soon as the new instance exists while `opencode-secrets.service` and `fetch-secrets.sh` retry. Bootstrap retries `head-bucket` for up to 10 minutes and retries `AccessDenied` while access propagates. If first boot times out because the grant was late, grant access and then replace or recover the instance as appropriate; do not assume the retry loop resumes after bootstrap fails. Check `/var/log/opencode-bootstrap.log` and `opencode-secrets.service` state.

The bucket retains `secrets.env` and OpenCode database and config backups across replacement, so the replacement instance reuses the same password and can restore OpenCode state manually over SSH using [Restore state from bucket backups](#restore-state-from-bucket-backups). Workspace `/home/ubuntu/workspace` is not backed up by the stack; its canonical backup is upstream git. AutoSnapshots belong to the old instance and are deleted when it is replaced. Run a final backup before replacing if you need state newer than the last nightly backup.

For an intentional Tailscale replacement, run `sudo /opt/opencode/bin/tailscale-setup.sh remove` on the old instance if it is reachable, then delete/deauthorize the old Tailscale device in the admin console (or choose a new `tailscaleHostname`) before deploying. Log out or delete the old device before replacement to avoid a suffixed/duplicate MagicDNS name; setup verifies the exact hostname, tag, and tailnet suffix and refuses to configure Serve on a mismatch. Store a fresh tagged auth key in the configured Parameter Store SecureString if the previous key was single-use or consumed. The deployment trigger reads the SecureString and uploads the auth key object first then the setup script for the replacement's exact CDK context; if only the parameter value changed, refresh the bucket auth-key object manually or change a trigger input before redeploying, and the next actual trigger reads the latest value. Wait for bootstrap completion or failure in `/var/log/opencode-bootstrap.log`; first boot runs `apply` automatically. The loader retries a missing setup script (404) for 20×15s (~5 minutes) while deployment uploads it, retries bucket `AccessDenied` for 40×15s and prints the same manual grant command on timeout, and rejects a stale setup script whose SHA-256 does not match the deployment.

### Tailscale exposure

`exposure=tailscale` is optional and replaces Caddy with Tailscale Serve (tailnet HTTPS) or explicit Tailscale Funnel (public HTTPS). OpenCode still listens only on `127.0.0.1:49374`. Caddy is not installed or configured, the Lightsail firewall opens only inbound TCP 22, and no Route 53 record is created. The stack still has one instance, one static IP, one private retained bucket, and the same five outputs; `Hostname` and `OpenCodeUrl` use `tailscaleHostname`.

| Mode                                           | Entry point                      | Inbound Lightsail TCP | DNS/TLS                                   | Access control                        |
| ---------------------------------------------- | -------------------------------- | --------------------- | ----------------------------------------- | ------------------------------------- |
| `exposure=caddy` (default)                     | Caddy on public 80/443           | 22, 80, 443           | `manual` or `route53`; Caddy certificates | OpenCode auth                         |
| `exposure=tailscale`, `tailscaleAccess=serve`  | Tailscale Serve on tailnet HTTPS | 22 only               | `manual` only; Tailscale certificate      | Tailnet grants/ACLs and OpenCode auth |
| `exposure=tailscale`, `tailscaleAccess=funnel` | Tailscale Funnel on public HTTPS | 22 only               | `manual` only; Tailscale certificate      | Anyone with the URL and OpenCode auth |

#### Prerequisites

- A Tailscale tailnet with admin access. `tailscaleHostname` must be exact `<device-label>.<tailnet-label>.ts.net` with lowercase DNS labels, one tailnet label, no scheme, and no trailing dot; it is not the CDK `hostname` value. Use an existing MagicDNS suffix.
- Enable **MagicDNS** and **HTTPS Certificates** for the tailnet in the Tailscale admin console. Setup checks `.CertDomains` before Serve/Funnel and fails closed if no certificate domain covers `tailscaleHostname`.
- Define the node tag `tag:opencode-lightsail` and grant tailnet access to the chosen HTTPS port. Setup verifies the node has this tag and that MagicDNS matches the configured suffix. Example policy fragment for the admin console (adapt to your tailnet; the stack never edits tailnet policy):

```json
{
  "tagOwners": {
    "tag:opencode-lightsail": ["autogroup:admin"]
  },
  "grants": [
    {
      "src": ["autogroup:member"],
      "dst": ["tag:opencode-lightsail"],
      "ip": ["443"]
    }
  ],
  "nodeAttrs": [
    {
      "target": ["tag:opencode-lightsail"],
      "attr": ["funnel"]
    }
  ]
}
```

Adjust the grant source, destination port (`443`, `8443`, or `10000`), and `nodeAttrs` for your policy. Omit the Funnel node attribute unless you intend to use Funnel; Public Funnel access is not protected by tailnet grants and is gated only by OpenCode authentication.

- Create a tagged auth key in the Tailscale admin console for `tag:opencode-lightsail`: preauthorized, non-ephemeral, and preferably single-use with a short expiry. Save it locally as `tailscale-auth.key` with mode `0600`. Store it as an operator-managed Parameter Store SecureString in the deployment account and region. The default parameter path is `/opencode-lightsail/<InstanceName>/tailscale-auth-key`; override only the public name/path with optional `-c tailscaleAuthKeyParameterName=...`:

  ```bash
  chmod 0600 tailscale-auth.key
  aws ssm put-parameter \
    --name /opencode-lightsail/<InstanceName>/tailscale-auth-key \
    --type SecureString --value file://tailscale-auth.key --region <region>
  ```

  Use `--overwrite` only when rotating. The parameter is operator-managed: use the default AWS-managed `aws/ssm` key, since the stack creates no SSM parameter, no `kms:Decrypt` policy statement, and no customer-managed KMS key resource. Never put the auth key value in CDK context, user data, templates, outputs, `secrets.env`, MOTD, logs, or backups; never pass key material on a command line or print it. The stack does not accept a `tailscaleAuthKey` value context key (unknown context keys are ignored); only `tailscaleAuthKeyParameterName` is read as public config.

- Tailscale deployments render the full `tailscale-setup.sh` at synthesis time. A Tailscale-only deployment trigger runs after the bucket exists, reads the configured SecureString with `WithDecryption: true` first (failing fast before any bucket credential is created if it is missing, empty, non-SecureString, or unreadable, including KMS decrypt failures), creates an ephemeral Lightsail bucket access key with `lightsail:CreateBucketAccessKey`, and uses that key's explicit credentials to upload the auth key object to `s3://<BucketName>/tailscale/<InstanceName>/auth-key` first, then the exact setup script to `s3://<BucketName>/tailscale/<InstanceName>/tailscale-setup.sh` second. Both S3 PutObject uploads wrap bounded exponential backoff with small jitter (about 42 seconds total retry budget across the invocation) for newly created Lightsail access key propagation (`InvalidAccessKeyId`) and safe transient network/5xx errors; non-retryable `AccessDenied`, `SignatureDoesNotMatch`, `NoSuchBucket`, and `PermanentRedirect` fail immediately. The trigger always attempts to delete the ephemeral access key with `lightsail:DeleteBucketAccessKey` in a `finally` block because Lightsail buckets do not support IAM-role or bucket-policy writes and allow at most two access keys per bucket; the Lambda and trigger timeout is 120 seconds to cover the retry budget plus cleanup. If cleanup fails after a successful upload, deployment fails with a manual `aws lightsail delete-bucket-access-key --bucket-name <BucketName> --access-key-id <AccessKeyId> --region <region>` command; if cleanup fails after an upload failure, the upload error is preserved and cleanup failure is logged. The packaged Node.js 26 TypeScript handler asset's generated `config.json` carries only public configuration; logs include only safe metadata such as bucket name and access key ID and never log the auth key or ephemeral secret access key. Its execution role can call `ssm:GetParameter` only on the configured parameter ARN and `lightsail:CreateBucketAccessKey`/`lightsail:DeleteBucketAccessKey` only on the exact bucket ARN resolved from the bucket's CloudFormation `BucketArn` attribute (which ends in a bucket UUID, not the bucket name); it has no `s3:PutObject` permission or bucket policy. No `kms:Decrypt` statement or customer-managed KMS key resource is used; the default AWS-managed `aws/ssm` key handles SecureString decryption through `GetParameter` for IAM principals in the account. The trigger re-runs when the handler, rendered script, public configuration, the public `tailscaleAuthKeyParameterName`, or rendered user data changes; changing only the Parameter Store value does not change the fingerprint and does not re-run the trigger (accepted design), and the next actual trigger reads the latest value. User data installs only a root-owned loader at `/opt/opencode/bin/tailscale-setup.sh` (mode `0750`). The loader verifies the object's SHA-256 against the deployment on every invocation, never caches it, and retries a missing object (404) for about five minutes while deployment uploads it. The standalone render command remains available for offline inspection or manual recovery, not normal deployment:

  ```bash
  CDK_DEFAULT_ACCOUNT=<account> CDK_DEFAULT_REGION=<region> \
    pnpm render:tailscale-setup \
    -c exposure=tailscale -c tailscaleHostname=<device>.<tailnet>.ts.net \
    > tailscale-setup.rendered.sh
  ```

  Include `-c instanceName=...`, `-c bucketName=...`, `-c tailscaleAccess=funnel`, and `-c tailscaleHttpsPort=8443` (or `10000`) when inspecting the exact deployment output. The object path is derived from `instanceName`, so deployments sharing the account-scoped default bucket do not collide. The setup script object is public configuration (no secrets), deployment-trigger-managed, and never deleted automatically by the trigger, setup, or backups.

- Bucket auth key object lifecycle: the trigger uploads `s3://<BucketName>/tailscale/<InstanceName>/auth-key` first from Parameter Store using an ephemeral Lightsail bucket access key that it deletes in `finally` (not the same thing as the bucket auth-key object). The downloaded `tailscale-setup.sh` deletes only that object after enrollment succeeds and the node is verified Running with the expected identity, tag, hostname, and DNS and Serve/Funnel configuration succeeds. It leaves the object in place on failure, never reads or modifies Parameter Store, and never deletes the setup script object. Deletion failure is a warning naming the object for manual cleanup. Fresh deployments need no manual S3 upload. If a deployment fails during cleanup of its ephemeral bucket access key, manually remove that key ID from the Lightsail bucket permissions; Lightsail buckets allow at most two access keys, so leaked keys can block later deployments.

- Tagged auth keys only: OAuth client enrollment, Headscale/`--login-server`, custom Tailscale domains, and multi-label tailnet suffixes are not supported.
- `tailscale-setup.sh apply` installs or upgrades the official Tailscale package and requires version `>=1.52.0`; the instance needs outbound access to Tailscale control/DERP servers. Default Lightsail egress works for this. Inbound UDP 41641 is not opened; Tailscale uses its outbound tunnel/NAT traversal/DERP.

#### Deploy Tailscale Serve or Funnel

Serve is the default Tailscale access mode and the non-public option. Deploy with:

```bash
pnpm deploy --profile <profile> \
  -c exposure=tailscale -c tailscaleHostname=box.tail1234.ts.net
```

Explicit Funnel on a non-default port:

```bash
pnpm deploy --profile <profile> \
  -c exposure=tailscale -c tailscaleHostname=box.tail1234.ts.net \
  -c tailscaleAccess=funnel -c tailscaleHttpsPort=8443
```

Tailscale mode requires `dnsMode=manual` (the default) and rejects `dnsMode=route53` and `tlsMode=http`. `tailscaleHttpsPort` accepts only `443`, `8443`, or `10000`; both Serve and Funnel use it, and `OpenCodeUrl` includes `:8443` or `:10000` when non-443. Changing `exposure`, `tailscaleHostname`, `tailscaleAccess`, or `tailscaleHttpsPort` updates `UserData` and `Networking.Ports` in place without replacing the instance or rerunning bootstrap. Follow [Update an existing instance after a config change](#update-an-existing-instance-after-a-config-change) to sync the newly rendered files and run the loader, or intentionally replace the instance after cleaning up the old Tailscale device. Changing `tailscaleAuthKeyParameterName` changes the trigger input and re-runs the trigger to upload the auth key and setup script from the new parameter without by itself changing user data.

#### Fresh deployment: deploy and verify (automated priming)

A fresh Tailscale deployment needs no manual S3 upload and no SSH `apply` step. Prepare the Parameter Store SecureString from the prerequisites, then deploy; the deployment trigger runs after the bucket exists, reads the SecureString with decryption, uploads the auth key object first and the setup script object second, and fails the stack deployment with an actionable message naming the parameter if it is missing or unreadable. Bootstrap enables OpenCode and cron, then runs the loader's `apply` automatically. Do not race bootstrap merely because SSH works: wait until the deployment finishes and first boot reaches completion or failure in `/var/log/opencode-bootstrap.log`. The bucket loader retries a missing setup-script object (404) for 20×15s (~5 minutes) while the deployment uploads it, retries `AccessDenied` for 40×15s, and rejects a SHA-256 mismatch without executing the stale script. `apply` and `remove` in the downloaded script take an exclusive non-blocking `flock` on `/run/opencode-tailscale.lock`; concurrent commands fail with `another tailscale-setup command is running; wait for it to finish`. `status` is read-only and unlocked but still uses the loader to fetch and verify the script.

1. Deploy the stack with `exposure=tailscale` as above.
2. Wait for stack deployment and bootstrap to finish. On a Parameter Store error, fix the SecureString or its access and redeploy; on a first-boot failure, inspect the bootstrap log. The MOTD prints `Tailscale Serve not configured` with recovery instructions instead of a dead URL when setup has not completed. The stack outputs `Hostname` and `OpenCodeUrl` describe the intended endpoint and become live only after first-boot `apply` succeeds.

   ```bash
   ssh -i ~/.ssh/LightsailDefaultKey-<region>.pem ubuntu@<PublicIp> \
     'sudo tail -n 200 /var/log/opencode-bootstrap.log'
   ```

3. Inspect status (recovery only if setup failed or you are rotating the key):

   ```bash
   ssh -i ~/.ssh/LightsailDefaultKey-<region>.pem ubuntu@<PublicIp> \
     'sudo /opt/opencode/bin/tailscale-setup.sh status'
   ```

   Each invocation of `/opt/opencode/bin/tailscale-setup.sh` is the small root-owned loader: it downloads the configured script from `s3://<BucketName>/tailscale/<InstanceName>/tailscale-setup.sh` into a fresh root-only temporary directory, verifies its SHA-256 against the deployment, passes the arguments through, and removes the temporary copy on exit. It never caches the script, so updates are taken from the bucket only when the hash matches the deployment. Missing objects retry for about five minutes while the deployment trigger uploads them, and `AccessDenied` retries 40×15s while bucket access propagates. `apply` installs/upgrades Tailscale, enables and starts `tailscaled.service`, enrolls the node with `tag:opencode-lightsail` if `NeedsLogin` or `--reauth`, verifies the exact DNS name/tags/MagicDNS suffix and certificate coverage, then creates/adopts the Serve or Funnel handler. If the node is already `Running` and verified and `--reauth` is not given, it does not call `tailscale up` or fetch the auth key. On successful enrollment, verification, and Serve/Funnel configuration, `tailscale-setup.sh` deletes only the bucket auth key object itself (`aws s3 rm s3://<BucketName>/tailscale/<InstanceName>/auth-key --region <region>`); it leaves the object in place on failure, never touches Parameter Store, and never deletes the setup script object. If you need to inspect or manually recover the script, `pnpm render:tailscale-setup` with the deploy's exact CDK account, region, and context still emits the same rendered script, and the loader prints the exact upload command on a missing or stale object.

   Recovery after a failed enrollment, expired key, or rotation: update the Parameter Store SecureString and either overwrite the bucket auth-key object manually or change a trigger input (such as `tailscaleAuthKeyParameterName`) and redeploy, then run `sudo /opt/opencode/bin/tailscale-setup.sh apply` (or `apply --reauth` for an already enrolled node). Because changing only the Parameter Store value does not re-run the trigger, a plain redeploy will not refresh the bucket object. Keep the setup script object in the bucket while the deployment remains active or may be replaced, because `apply`, `remove`, and `status` fetch it through the loader; the deployment trigger re-uploads a matching object when the handler, script, public config, parameter name, or rendered user data changes, and you can delete it when rolling back or decommissioning. Deleting the auth key does not deauthorize the node or remove Serve/Funnel. Manage node access by deleting the device in the Tailscale admin console.

#### Verify Tailscale Serve or Funnel

Check the Lightsail firewall: Tailscale mode opens only TCP 22. Public 80/443 are closed and refused, and no Caddy is installed.

```bash
aws lightsail get-instance-port-states --instance-name <InstanceName> --region <region>
```

Check the node identity, certificate domains, Serve status, and ownership state on the instance:

```bash
ssh -i ~/.ssh/LightsailDefaultKey-<region>.pem ubuntu@<PublicIp> \
  'sudo tailscale status --json | jq "{BackendState, DNSName: .Self.DNSName, Tags: .Self.Tags, CertDomains}"'
ssh -i ~/.ssh/LightsailDefaultKey-<region>.pem ubuntu@<PublicIp> \
  'sudo tailscale serve status --json; sudo cat /opt/opencode/tailscale-serve.state'
ssh -i ~/.ssh/LightsailDefaultKey-<region>.pem ubuntu@<PublicIp> \
  'sudo /opt/opencode/bin/tailscale-setup.sh status; tailscale version'
```

Expect `BackendState` = `Running`, `Self.DNSName` matching `tailscaleHostname` (ignoring the trailing dot), `Self.Tags` containing `tag:opencode-lightsail`, `CurrentTailnet.MagicDNSSuffix` matching the configured suffix, `CertDomains` covering `tailscaleHostname`, and Tailscale `>=1.52.0`. The state file `/opt/opencode/tailscale-serve.state` is root-owned mode `0600` and looks like:

```text
{"version":1,"hostname":"box.tail1234.ts.net","hostport":"box.tail1234.ts.net:443","port":443,"access":"serve","target":"http://127.0.0.1:49374"}
```

Live Serve status should show the exact handler at that hostport and port with `HTTPS == true` and `.AllowFunnel[hostport]` `true` only for Funnel. The handler target is always `http://127.0.0.1:49374`. Never run `tailscale serve reset`, `tailscale funnel reset`, or legacy `--reset`; setup preserves unrelated handlers and ports.

Verify access from a granted tailnet device using the URL from `OpenCodeUrl` or the MOTD:

```bash
curl -fsS https://box.tail1234.ts.net
```

For Serve, also confirm an ungranted tailnet device and the public internet are denied (timeout/refused). An ungranted device should not reach the handler, and public `http://<PublicIp>` / `https://<PublicIp>` must be refused because only TCP 22 is open. OpenCode authentication still protects the UI after network reachability. For Funnel, anyone with the public URL can reach OpenCode as long as Funnel is active; verify public reachability deliberately and confirm the Funnel warning in the MOTD. A reboot should leave Serve registered via Tailscale's `--bg` persistence without rerunning bootstrap; verify `tailscaled.service` and the Serve status.

Serve proxy throughput can be lower than Caddy. Check a transfer from a tailnet device; if throughput is insufficient, use the [SSH loopback tunnel](#connect-from-a-local-tui) fallback or roll back to Caddy.

#### Funnel warning and admin approval

Tailscale Funnel exposes OpenCode to the public internet, not just the tailnet. Anyone with the URL can reach the OpenCode login page and must be stopped only by OpenCode authentication; tailnet ACLs and grants do not protect a Funnel endpoint. Tailscale advises against Funnel for sensitive data. Use it only when public exposure is explicitly required.

Funnel requires the node attribute/admin enablement for the node, plus MagicDNS, HTTPS Certificates, and a supported port (`443`, `8443`, or `10000`). `--yes` only suppresses local Tailscale CLI prompts; it cannot grant tailnet admin or node-attribute approval. Setup prints the public-access warning before Funnel registration. If the Funnel command runs but `.AllowFunnel[hostport]` does not become `true` (for example approval is still pending), setup fails without writing the ownership state file and prints the Funnel prerequisites. The MOTD prints the Funnel public warning only when Funnel is configured and live `AllowFunnel` is active. Turning Funnel off requires explicit `remove` (or an intentional replacement); a config-only update to `tailscaleAccess=serve` updates the stack in place but does not rerun bootstrap or touch the running handler, and setup never silently downgrades a live public handler to Serve.

#### Diagnostics and recovery

Inspect setup output, state, Tailscale service logs, and connectivity before changing anything:

```bash
sudo /opt/opencode/bin/tailscale-setup.sh status
sudo systemctl status tailscaled.service --no-pager
sudo journalctl -u tailscaled.service -n 100 --no-pager
sudo tailscale serve status --json
sudo cat /opt/opencode/tailscale-serve.state
tailscale netcheck
aws s3api head-object --bucket <BucketName> --key tailscale/<InstanceName>/tailscale-setup.sh --region <region>
aws s3api head-object --bucket <BucketName> --key tailscale/<InstanceName>/auth-key --region <region>
```

Common failures and recovery:

- **Missing setup script (HTTP 404) or SHA-256 mismatch:** the deployment trigger uploads the auth key object then the setup script automatically during stack deployment and fails the deployment on SecureString read or upload failure. The loader retries a missing object for 20×15s (~5 minutes) while the trigger uploads it, then fails before executing the script. A missing object prints the exact `s3://<BucketName>/tailscale/<InstanceName>/tailscale-setup.sh` URI plus the render and upload commands; a mismatch prints the observed and expected SHA-256 and the same upload instructions. Check the stack deployment events first. Remember that a template/config change updates the stack in place without rerunning bootstrap, so an existing instance keeps its old loader and expected SHA-256 and rejects the newly uploaded script until the loader is synced. To recover without replacement, sync the newly rendered loader/user-data/bootstrap files from the deployed stack template (see [Update an existing instance after a config change](#update-an-existing-instance-after-a-config-change)), or render with the exact CDK context and upload a script matching the loader currently installed, then rerun `sudo /opt/opencode/bin/tailscale-setup.sh apply`. The loader never caches or executes a mismatched object; intentional replacement is the alternative when you cannot sync the files.
- **Missing or unreadable SecureString parameter:** the deployment trigger fails the stack deployment fast with an actionable message naming the configured parameter (`/opencode-lightsail/<InstanceName>/tailscale-auth-key` by default or `tailscaleAuthKeyParameterName`). It fails on `ParameterNotFound`, access denied for `ssm:GetParameter`, KMS decrypt failures (the default AWS-managed `aws/ssm` key is expected; a customer-managed KMS key is unsupported), missing/empty values, or a non-SecureString parameter, and never logs key material. Create or update the parameter as a SecureString in the deployment region and redeploy. If you only changed the parameter value after an earlier deployment, the trigger will not re-run by itself; refresh the bucket auth-key object manually or change a trigger input such as `tailscaleAuthKeyParameterName` before redeploying.
- **Missing auth key object (HTTP 404):** setup fails with the exact object URI, upload command, and `sudo /opt/opencode/bin/tailscale-setup.sh apply` instructions. The object is normally uploaded by the trigger from Parameter Store and deleted automatically after successful verified enrollment, so a missing object during first boot indicates the trigger did not upload it or the object was deleted earlier. Provide a fresh key via the SecureString and trigger rerun/manual overwrite, then rerun `apply` (or `apply --reauth` for a running node). An expired, consumed, or rejected key fails during `tailscale up` and leaves the bucket object in place; store a fresh tagged preauthorized key, refresh the bucket object, and rerun `apply --reauth` when rotating an already enrolled node.
- **Bucket access denied:** the loader retries `AccessDenied` while reading the setup script and the downloaded script retries it while reading the auth key, 40 times at 15-second intervals each, then prints the manual grant command:

  ```bash
  aws lightsail set-resource-access-for-bucket \
    --bucket-name <BucketName> \
    --resource-name <InstanceName> \
    --access allow \
    --region <region>
  ```

  Run that promptly after any instance replacement or late bucket access, then rerun `apply` if bootstrap timed out. Check `fetch-secrets.sh`, `opencode-secrets.service`, and the bootstrap log as well; all three helpers retry while access propagates.

- **MagicDNS or HTTPS Certificates disabled / certificate does not cover hostname:** the preflight fails before Serve/Funnel if `.CertDomains` does not cover `tailscaleHostname`. Enable MagicDNS and HTTPS Certificates in the admin console, confirm `CertDomains` includes the hostname or a covering wildcard/domain, then rerun `apply`.
- **Wrong MagicDNS name, suffix, or tag:** verification prints observed versus expected DNS name/suffix/tags and refuses before Serve/Funnel. Delete or deauthorize the conflicting/old device in the admin console, or create a new tagged key and run `sudo /opt/opencode/bin/tailscale-setup.sh apply --reauth`. Use `remove` and re-enroll if needed. This commonly happens after replacing an instance while the old node still holds the hostname; setup fails closed instead of creating a suffixed duplicate or proceeding.
- **State mismatch or malformed state:** if `/opt/opencode/tailscale-serve.state` exists but is malformed, not root-owned, or does not match configured hostname/port/access/target, `apply` refuses, prints state and live status, and leaves everything untouched. Inspect both before deliberate cleanup. `remove` also requires the recorded exact handler and visibility; it refuses on drift.
- **Port collision or handler drift:** setup refuses without overwriting or resetting. Typical refusals are an unrelated web handler on the same `:port`, another service occupying the TCP port without HTTPS, an orphan HTTPS listener without our web handler, exact-handler/target drift, missing HTTPS flag, or a live public Funnel handler when Serve is desired. The refusal prints current state/live status and suggests choosing `tailscaleHttpsPort=8443` or `10000`, or `remove`. Recover by manually removing an unrelated handler only if you own it, or by redeploying with `-c tailscaleHttpsPort=8443` (or `10000`): that updates the stack in place, so then sync the newly rendered loader, run `remove` for the old owned handler, run `apply`, or intentionally replace the instance after deleting the old Tailscale device. Never use `serve reset`, `funnel reset`, or `--reset`.
- **Lock contention:** `apply` or `remove` fails if another setup command holds `/run/opencode-tailscale.lock` (for example bootstrap's first-boot `apply`). Wait for bootstrap to reach completion/failure in `/var/log/opencode-bootstrap.log` or for the other command to finish, then retry. Do not kill `tailscaled` or delete the lock file while a command runs.
- **Tailscale version/package install failure:** setup configures the official Tailscale Ubuntu apt repository and requires `>=1.52.0`; if apt or the version check fails, inspect `tailscale version`, apt output, and `journalctl -u tailscaled.service`. Restricted egress or blocked control/DERP connectivity can be checked with `tailscale netcheck`.

#### Auth-key rotation and Serve removal

Auth-key rotation does not change user data and does not replace the instance. The normal source of truth is the operator-managed Parameter Store SecureString, but changing only its value does not re-run the deployment trigger because the trigger fingerprint excludes secret values. Create a new tagged preauthorized key, update the SecureString, then either change a trigger input such as `tailscaleAuthKeyParameterName` and redeploy or, because the trigger will not re-run on a value-only change, overwrite the bucket auth-key object manually for this rotation. Run `apply --reauth`; the setup script deletes the bucket auth-key object after verified reauthentication and Serve/Funnel success:

```bash
chmod 0600 tailscale-auth-new.key
aws ssm put-parameter \
  --name /opencode-lightsail/<InstanceName>/tailscale-auth-key \
  --type SecureString --value file://tailscale-auth-new.key --region <region> --overwrite
# Value-only Parameter Store change does not re-run the trigger. For a manual
# rotation fallback, overwrite the bucket object and run --reauth:
aws s3 cp tailscale-auth-new.key \
  s3://<BucketName>/tailscale/<InstanceName>/auth-key --region <region>
ssh -i ~/.ssh/LightsailDefaultKey-<region>.pem ubuntu@<PublicIp>
sudo /opt/opencode/bin/tailscale-setup.sh apply --reauth
sudo /opt/opencode/bin/tailscale-setup.sh status
```

`apply --reauth` fetches the auth key object and runs `tailscale up --force-reauth`; without `--reauth`, a running verified node skips the auth key object and does not delete a newly uploaded key. On successful reauthentication and verification, `tailscale-setup.sh` removes only the bucket auth-key object itself; on failure it leaves the object in place, and it never touches Parameter Store, the setup script object, or tailnet devices. If the cleanup warning appears, delete the auth key object manually. Revoke the old key and delete/deauthorize the old device if replacing identity in the Tailscale admin console. The loader still fetches and SHA-256-verifies `tailscale/<InstanceName>/tailscale-setup.sh` from the bucket on every invocation, so keep that object in place; deployment changes re-upload it automatically via the deployment trigger. The loader never deletes bucket objects; the setup script never deletes the setup script object.

Remove only the owned Serve/Funnel handler:

```bash
sudo /opt/opencode/bin/tailscale-setup.sh remove
```

`remove` verifies that the recorded state matches live owned handler/visibility, runs only the mode-specific `tailscale serve --https=<port> off` or `tailscale funnel --https=<port> off`, confirms the handler is gone, and deletes only `/opt/opencode/tailscale-serve.state`. If no state file exists it reports `no owned Tailscale Serve handler recorded` and exits 0. It does not touch unrelated ports/handlers, stop or disable `tailscaled`, uninstall Tailscale, log out the node, or delete bucket objects; only `apply` removes the auth key object after verified enrollment. To decommission fully: run `remove` while the setup script object is readable, delete the setup script and any remaining auth key object, delete the Parameter Store parameter if no longer needed, revoke keys, optionally `sudo tailscale logout`, delete the device in the Tailscale admin console, and uninstall Tailscale manually only if desired.

#### Move an existing Caddy deployment to Tailscale

1. Run a final backup on the current instance: `sudo /opt/opencode/bin/backup-sync.sh`.
2. Create the tagged auth key SecureString at the resolved parameter path for the new `InstanceName` (default `/opencode-lightsail/<InstanceName>/tailscale-auth-key`) in Parameter Store. Switch context to `exposure=tailscale`, `tailscaleHostname=<device>.<tailnet>.ts.net`, and `dnsMode=manual`. Drop Route 53 context (`dnsMode=route53`, `hostedZoneId`) because Tailscale rejects it; remove the old Route 53 record separately if desired. The deployment trigger reads the SecureString and uploads the auth key object then the setup script during deployment.
3. Run `pnpm diff --profile <profile>`. Expect UserData and firewall changes from 22/80/443 to 22 only and no Route 53 resource; these properties update in place, not as an instance replacement.
4. Deploy. CloudFormation updates the template in place and does not rerun bootstrap, so choose one path:
   - **Keep the existing instance:** sync the newly rendered loader/user-data/bootstrap files from the deployed stack template (see [Update an existing instance after a config change](#update-an-existing-instance-after-a-config-change)), install the Tailscale loader and `apply` as above, and stop/disable Caddy. The instance name, static IP, root disk, and existing bucket access are preserved.
   - **Intentional replacement:** snapshot/backup first, then replace the instance (for example change `instanceName` or `bundleId`, or delete/recreate), grant bucket access promptly with `aws lightsail set-resource-access-for-bucket` above, and wait for bootstrap to complete or fail in `/var/log/opencode-bootstrap.log`. The trigger uploads the auth key object then the setup script (the loader retries 404 for about five minutes if bootstrap races it), and first boot runs `apply` automatically. If the auth key was stale or access was late, update/refresh the key and run `sudo /opt/opencode/bin/tailscale-setup.sh apply`.
5. Verify Tailscale access as above. If you replaced the instance, restore OpenCode database/config from bucket backups manually and workspace from git (the old root state is lost on replacement). Update or remove the old manual DNS `A` record as appropriate: Serve needs no public DNS, and Funnel uses `*.ts.net` DNS. The old Caddy instance has no Tailscale node.

#### Roll back Tailscale to Caddy

1. On the Tailscale instance, run a final backup and then `sudo /opt/opencode/bin/tailscale-setup.sh remove` if reachable. If unreachable, inspect status and remove the owned handler deliberately; never reset all handlers. Optionally `sudo tailscale logout` and delete the old Tailscale device in the admin console so it cannot conflict with future names. Skip Tailscale CLI steps if the instance is already gone.
2. Deploy Caddy with `exposure=caddy` and Caddy-only context, for example:

   ```bash
   pnpm deploy --profile <profile> \
     -c exposure=caddy -c hostname=<your-domain>
   ```

   Add `-c dnsMode=route53 -c hostedZoneId=...` and optional `-c recordName=...` only if using Route 53, and optional `-c tlsMode=auto|http`. Explicitly drop `-c tailscaleAccess=funnel` (funnel with `caddy` fails validation) and omit `-c tailscaleHostname`/`-c tailscaleHttpsPort` (valid values are ignored under Caddy, but omit for clarity). The stack update is in place (ports 22/80/443 reopened and new Caddy UserData rendered), not an instance replacement; cloud-init/bootstrap does not rerun, so either sync the newly rendered Caddy files and start Caddy/disable Tailscale on the existing instance, or intentionally replace the instance. Existing Tailscale state is not cleaned up automatically.

3. Grant bucket access promptly with `aws lightsail set-resource-access-for-bucket`, wait for bootstrap, and restore OpenCode database/config from bucket backups manually if needed. Update the manual DNS `A` record to the new `PublicIp`; Route 53 mode updates its record automatically.
4. Delete any `s3://<BucketName>/tailscale/<InstanceName>/auth-key` and `s3://<BucketName>/tailscale/<InstanceName>/tailscale-setup.sh` objects still present, delete local key copies, delete the Parameter Store SecureString if no longer needed, revoke reusable keys, and delete the old Tailscale node if not already deleted. The retained bucket and backups remain.

### DNS and TLS modes (Caddy exposure only)

These settings apply only when `exposure=caddy` (the default). Under `exposure=tailscale`, CDK rejects `dnsMode=route53` and `tlsMode=http`; no Route 53 record, Caddy service, or Let's Encrypt certificate is created. Tailscale Serve/Funnel use Tailscale-issued certificates when MagicDNS and HTTPS Certificates are enabled. `hostname`, `dnsMode`, `recordName`, and `tlsMode=auto` remain validated but are unused by Tailscale outputs/assets.

In the default Caddy `tlsMode=auto`, Caddy uses the configured `hostname` as its site address. Caddy listens publicly on TCP 80 and 443, redirects HTTP to HTTPS, obtains and renews Let's Encrypt certificates with HTTP-01, and proxies WebSocket and SSE traffic to `127.0.0.1:49374`. OpenCode stays on loopback. Caddy adds no authentication layer.

The stack opens inbound TCP 22, 80, and 443 for IPv4 and IPv6 in Caddy mode; Tailscale mode opens only 22. Public HTTPS also requires a DNS record for `hostname` that points at the `PublicIp` output.

With `tlsMode=http`, Caddy uses a `:80` catch-all site and proxies to `127.0.0.1:49374`. It does not request certificates and does not use `hostname`. There is no TLS. Use this mode only for testing or trusted networks.

In `manual` DNS mode, create an `A` record at any DNS provider:

- Name: the configured `hostname`, for example `opencode.example.com`.
- Type: `A`.
- Value: the stack `PublicIp` output.
- TTL: the provider default or 300 seconds.

For Cloudflare, set the record to **DNS only** (grey cloud), not proxied (orange cloud). Let's Encrypt HTTP-01 validation must reach Caddy on port 80. Caddy retries certificate issuance until DNS resolves to the static IP.

In `route53` mode, CDK creates one `A` record in the supplied hosted zone with the name `recordName` (default `hostname`) that points at the static IP. CDK manages only the record, not the hosted zone.

### Verify HTTPS and Caddy (Caddy exposure only)

These checks apply to `exposure=caddy`; for Tailscale, use [Verify Tailscale Serve or Funnel](#verify-tailscale-serve-or-funnel). After deployment and DNS propagation, check DNS, TLS, and Caddy:

```bash
dig +short <Hostname>
curl -I http://<Hostname>
curl -I https://<Hostname>
ssh -i ~/.ssh/LightsailDefaultKey-eu-west-2.pem ubuntu@<PublicIp>
sudo systemctl status caddy --no-pager
sudo journalctl -u caddy -b --no-pager
```

`curl -I http://<Hostname>` should redirect to HTTPS. `curl -I https://<Hostname>` should return a valid certificate response. Live acceptance of HTTPS, web login, pairing, and TUI connections requires a deployed Lightsail instance and a DNS record that points at it. Local `pnpm test` and `pnpm synth` only verify configuration and synthesized templates.

## Connect and inspect

### Login MOTD

An interactive SSH login prints the MOTD. With the default Caddy exposure it shows the OpenCode URL, `OPENCODE_PASSWORD`, `opencode.service` and `caddy.service` status, workspace path, and pairing/TUI commands. With `exposure=tailscale`, it shows `opencode.service` and `tailscaled.service` status; before Serve/Funnel is configured and verified it prints `Tailscale Serve not configured` with recovery instructions (the auth-key upload fallback and `tailscale-setup.sh apply`) instead of a dead URL (fresh deployments are primed automatically by the deployment trigger). Once configured it prints the exact Tailscale URL (including `:<tailscaleHttpsPort>` when not 443), pairing/TUI commands, and a Funnel public warning only while a live Funnel handler is active. Non-interactive commands such as `scp` and `ssh host command` still run the MOTD script as root but PAM does not display its text.

### GitHub CLI, Docker, and Git identity

Bootstrap installs GitHub CLI (`gh`) and Docker Engine with the Compose plugin. Docker runs as a system service and `ubuntu` is in the `docker` group; open a fresh SSH session after group changes before running `docker` commands. Authenticate GitHub CLI as `ubuntu` when needed:

```bash
gh auth login
gh auth setup-git
```

Bootstrap does not configure a Git commit identity. Set `ubuntu`'s name and email so commits match the linked GitHub account; otherwise git derives an unattributed address such as `ubuntu@<hostname>`, which can block providers such as Vercel:

```bash
git config --global user.name "<your-name>"
git config --global user.email "<github-email>"
```

### Check server health

```bash
sudo bash -c 'set -a; . /opt/opencode/secrets.env; set +a; curl -fsS -u "opencode:${OPENCODE_PASSWORD}" http://127.0.0.1:49374/api/info'
```

A healthy server returns HTTP 200 with JSON server info. Unauthenticated requests are rejected. The loopback check works in both Caddy and Tailscale exposure modes.

### Sign in from a browser

Open the URL printed by the stack (`OpenCodeUrl`) or MOTD and sign in with `OPENCODE_PASSWORD` from `sudo cat /opt/opencode/secrets.env` on the instance. In Caddy mode that is `https://<Hostname>` (or `http://<PublicIp>` with `tlsMode=http`). In Tailscale mode use `https://<tailscaleHostname>` (with `:<tailscaleHttpsPort>` when not 443) only after Serve/Funnel is configured and verified. No pairing is required for password login.

### Create a pairing link

SSH to the instance as `ubuntu` and run `opencode pair` against the configured URL. For the default Caddy mode:

```bash
ssh -i ~/.ssh/LightsailDefaultKey-eu-west-2.pem ubuntu@<PublicIp>
opencode pair --url https://<Hostname>
```

For Tailscale mode, use the exact URL printed by the MOTD or `OpenCodeUrl` (for example `https://box.tail1234.ts.net` or `https://box.tail1234.ts.net:8443`) after Serve/Funnel is configured. `opencode pair` uses the running managed service registration to mint a one-time link or QR code that points at that URL. Links are single-use and expire after a few minutes. Open the link or scan the QR code in the browser to receive a signed-in session. Paired sessions persist across reconnects until you change the server password. Changing the password revokes all paired sessions. In Caddy mode the URL is served by Caddy once DNS points at the static IP; in Tailscale mode it is served by Tailscale Serve/Funnel after `apply`.

### Connect from a local TUI

Connect a local TUI directly to the HTTPS endpoint with the server password. For the default Caddy mode:

```bash
OPENCODE_PASSWORD='<password>' opencode --server https://<Hostname>
```

For Tailscale mode, substitute the exact URL from the MOTD or `OpenCodeUrl` (for example `https://box.tail1234.ts.net` or `https://box.tail1234.ts.net:8443`). In Serve mode the device must be granted tailnet access; in Funnel mode the endpoint is publicly reachable. No pairing is needed for the TUI. Sessions, tools, and shell commands run on the instance. A local and remote version mismatch warns instead of disconnecting.

If public HTTPS is unavailable, forward the loopback OpenCode port over SSH and use `http://127.0.0.1:49374` as a fallback:

```bash
ssh -i ~/.ssh/LightsailDefaultKey-eu-west-2.pem -L 49374:127.0.0.1:49374 ubuntu@<PublicIp>
OPENCODE_PASSWORD='<password>' opencode --server http://127.0.0.1:49374
```

### Inspect status, logs, and secrets

Inspect the synthesized stack and its diff locally:

```bash
pnpm synth
pnpm diff --profile <your-profile>
```

Check the instance state and static IP:

```bash
aws lightsail get-instance --instance-name <InstanceName> --region eu-west-2
aws lightsail get-static-ip --static-ip-name <InstanceName>-ip --region eu-west-2
```

Connect over SSH:

```bash
ssh -i ~/.ssh/LightsailDefaultKey-eu-west-2.pem ubuntu@<PublicIp>
```

On the instance, inspect bootstrap, services, and logs:

```bash
sudo tail -n 200 /var/log/opencode-bootstrap.log
sudo systemctl status opencode-secrets.service opencode.service --no-pager
sudo journalctl -u opencode-secrets.service -b --no-pager
sudo journalctl -u opencode.service -b --no-pager
sudo journalctl -u opencode.service -f
# Caddy exposure:
sudo systemctl status caddy --no-pager
sudo journalctl -u caddy -b --no-pager
# Tailscale exposure:
sudo systemctl status tailscaled.service --no-pager
sudo journalctl -u tailscaled.service -b --no-pager
sudo /opt/opencode/bin/tailscale-setup.sh status
sudo tailscale status --json | jq '{BackendState, DNSName: .Self.DNSName, Tags: .Self.Tags, CertDomains}'
sudo tailscale serve status --json
sudo cat /opt/opencode/tailscale-serve.state
ls -l /opt/opencode/secrets.env /opt/opencode/tailscale-serve.state /home/ubuntu/.config/opencode/service.json
```

`/opt/opencode/secrets.env` is mode `0600` and contains `OPENCODE_PASSWORD`. `/opt/opencode/tailscale-serve.state` exists only in Tailscale mode, is root-owned mode `0600`, and records the owned handler metadata. In Tailscale mode `/opt/opencode/bin/tailscale-setup.sh` (mode `0750`) is a root-owned loader, not the full setup script: it downloads `s3://<BucketName>/tailscale/<InstanceName>/tailscale-setup.sh` into a fresh root-only temporary directory, verifies its SHA-256 against the deployment, runs it with the supplied arguments, and removes the temporary copy on exit. The setup script object is rendered at synthesis and uploaded automatically by the Tailscale deployment trigger; it contains only public configuration, not secrets. The Tailscale auth key is operator-managed as a Parameter Store SecureString (default `/opencode-lightsail/<InstanceName>/tailscale-auth-key`, optional `tailscaleAuthKeyParameterName` override); the deployment trigger reads it with decryption and uploads the temporary bucket object at `s3://<BucketName>/tailscale/<InstanceName>/auth-key` before uploading the setup script. The secret value is never in `secrets.env`, user data, templates, outputs, MOTD, logs, or backups. Setup fetches the bucket object only when enrollment or `--reauth` is needed, under `/run/opencode-tailscale.*` (mode `0600`), strips newlines into a `0600` file, removes/shreds temporary files on exit, and deletes the bucket auth key object only after verified enrollment; it never touches Parameter Store. Never print, copy, or pass the key on a command line; treat the key, `secrets.env`, and database/config backups as secrets:

```bash
sudo cat /opt/opencode/secrets.env
aws s3 ls s3://<BucketName>/ --region eu-west-2
aws s3api head-object --bucket <BucketName> --key tailscale/<InstanceName>/tailscale-setup.sh --region eu-west-2
aws s3api head-object --bucket <BucketName> --key tailscale/<InstanceName>/auth-key --region eu-west-2
aws s3 cp s3://<BucketName>/secrets.env - --region eu-west-2
```

Use `head-object` only for key metadata/existence and the grant diagnostics in [Tailscale exposure](#tailscale-exposure); do not download the auth key just to inspect it.

## Back up and restore

### Backup schedule and behavior

Two independent recovery layers exist:

1. A Lightsail AutoSnapshot of the whole instance daily at 03:00 UTC, with the Lightsail default seven-day snapshot window.
2. A nightly OpenCode state backup at 04:30 UTC, after the AutoSnapshot, run as root by `/etc/cron.d/opencode-backup`.

The backup script `/opt/opencode/bin/backup-sync.sh` does the following:

- Creates `/opt/opencode/backups/opencode-db-<UTC stamp>.db` with `sqlite3 <db> ".backup ..."` for an online, SQLite-consistent copy. It writes to a temporary file, enforces mode `0600`, and renames the file into place. Temporary files are removed on error. A missing OpenCode database fails with a non-zero exit and a clear log entry.
- Archives only non-secret config files from `/home/ubuntu/.config/opencode` (`opencode.json`, `opencode.jsonc`, and `config.json` when present) to `/opt/opencode/backups/opencode-config-<UTC stamp>.tar.gz`. It explicitly excludes `service.json` and `cli.json` and skips the archive when no config files exist.
- Syncs `opencode-db-*.db` and `opencode-config-*.tar.gz` to `s3://<BucketName>/backups/` in `eu-west-2` with the instance bucket access. The local backup directory is root-owned and mode `0700`.
- Verifies each freshly uploaded database and config artifact with `aws s3api head-object` and compares `ContentLength` to the local file size before pruning. A sync or verification failure exits non-zero and prunes nothing.
- After successful verification, prunes local artifacts and bucket objects older than `backupRetentionDays` with `aws s3api list-objects-v2` and `jq`. It prunes only recognized backup artifact names, never prunes the newest valid database/config set or `secrets.env`, and leaves unrelated objects untouched.
- Logs every action to `/var/log/opencode-backup.log` and exits non-zero on SQLite, archive, list, prune, or sync failures.

Run the job or a no-mutation dry run manually:

```bash
sudo /opt/opencode/bin/backup-sync.sh
sudo DRY_RUN=1 /opt/opencode/bin/backup-sync.sh
sudo DRY_RUN=1 RETENTION_DAYS=7 /opt/opencode/bin/backup-sync.sh
```

`DRY_RUN=1` creates no local artifacts or directories, logs what it would create and sync, and calls `aws s3 sync --dryrun`. It deletes nothing locally or in the bucket. `RETENTION_DAYS` overrides the configured `backupRetentionDays` for one run. The configured value is written into the rendered script at first boot. Changing the context value requires replacing the instance or using the environment override for one run.

### Backup inventory and secret handling

- `s3://<BucketName>/secrets.env`: generated server password. It is retained across instance replacement and is not part of the database or config backups.
- `s3://<BucketName>/tailscale/<InstanceName>/tailscale-setup.sh`: deployment-uploaded rendered Tailscale setup script. It is non-secret public configuration, rendered at synthesis with the same CDK account, region, and context as the deploy, uploaded by the Tailscale-only deployment trigger after the bucket exists using an ephemeral Lightsail bucket access key deleted in `finally` (after the auth key object; failing deployment on SecureString read, credential, upload, or post-upload cleanup failure), and fetched and SHA-256-verified by the loader on every `apply`, `remove`, and `status` invocation. The loader retries a missing object for about five minutes while deployment uploads it; a stale object fails on hash mismatch. The trigger re-uploads when the handler, rendered script, public config, the public `tailscaleAuthKeyParameterName`, or rendered user data changes; changing only the Parameter Store value does not re-run it, and the next actual trigger reads the latest value. Keep it in place while the deployment is active or may be replaced; it is not included in backup artifacts and is never deleted automatically by the trigger or setup.
- `s3://<BucketName>/tailscale/<InstanceName>/auth-key`: temporary Tailscale auth-key object, uploaded by the deployment trigger from the operator-managed Parameter Store SecureString (default `/opencode-lightsail/<InstanceName>/tailscale-auth-key`; override the public name with `tailscaleAuthKeyParameterName`). It is sensitive, not embedded in user data/template/MOTD/outputs, and not included in backup artifacts. `tailscale-setup.sh` deletes it after verified enrollment and Serve/Funnel configuration; it stays in place on failure. The trigger does not re-run when only the Parameter Store value changes, so refresh the bucket object manually or change a trigger input for rotation. Never touch or log Parameter Store values from the instance.
- `opencode-db-<UTC stamp>.db`: full OpenCode SQLite state. It contains sessions and provider credentials or OAuth tokens configured through OpenCode. Treat every database backup as a secret.
- `opencode-config-<UTC stamp>.tar.gz`: non-secret configuration files only. Secrets such as `service.json` and `cli.json` are excluded.
- The Lightsail bucket is private, lives in the `OpenCodeLightsail` stack, and is retained across stack deletion. Bucket access is declared with `ResourcesReceivingAccess`; an imported bucket may need a follow-up deploy and drift check, and a replacement instance may need the optional manual grant. Anyone with bucket or instance access can read the password, database, provider credentials, any Tailscale auth-key object left in the bucket, and the non-secret Tailscale setup script object.
- The workspace is not backed up. Its canonical backup is upstream git.

### Restore a whole instance from a Lightsail snapshot

Use this procedure after disk corruption or a failed instance. Data written after the snapshot time is lost.

1. In the Lightsail console, choose Snapshots, select an automatic snapshot of the instance, and create a new instance from it in `eu-west-2`.
2. Detach the static IP from the old instance if it is still attached. Attach `<InstanceName>-ip` (the stack static IP) to the new instance. The public address and DNS record stay unchanged.
3. SSH in and verify the stack:

```bash
sudo systemctl status opencode-secrets.service opencode.service --no-pager
sudo tail -n 100 /var/log/opencode-bootstrap.log
# Caddy exposure:
sudo systemctl status caddy --no-pager
# Tailscale exposure:
sudo systemctl status tailscaled.service --no-pager
sudo /opt/opencode/bin/tailscale-setup.sh status
sudo bash -c 'set -a; . /opt/opencode/secrets.env; set +a; curl -fsS -u "opencode:${OPENCODE_PASSWORD}" http://127.0.0.1:49374/api/info'
```

The snapshot contains local backups, secrets, config, and the workspace as of the snapshot time. In Tailscale mode it also contains `/var/lib/tailscale/tailscaled.state` and `/opt/opencode/tailscale-serve.state`, which copy the node identity and Serve ownership state; the setup script itself is still fetched from the bucket by the loader. Never run the old and restored instances concurrently. The restored device can conflict with or duplicate the old device's MagicDNS name; setup verifies the exact name/tags/suffix and refuses on mismatch. Delete/deauthorize the old device in the Tailscale admin console, or on the restored instance run `sudo tailscale logout`, delete the old device, ensure the matching auth key and setup script objects are at `s3://<BucketName>/tailscale/<InstanceName>/auth-key` and `s3://<BucketName>/tailscale/<InstanceName>/tailscale-setup.sh` (the deployment trigger uploads them from Parameter Store on deploy; redeploy if config or asset changed, remembering a value-only Parameter Store change does not re-run the trigger), then run `sudo /opt/opencode/bin/tailscale-setup.sh apply --reauth` (or `apply` if the node needs login) and verify identity/Serve. Never use `serve reset`, `funnel reset`, or `--reset`.

### Restore state from bucket backups

Use this procedure to restore OpenCode sessions and configuration into a fresh instance while reusing the retained bucket secrets. The bucket keeps `secrets.env`, so the fresh instance boots with the same password. On a fresh deploy, declarative `ResourcesReceivingAccess` grants the new instance bucket access automatically; a replacement instance may need the manual grant from [Resize or replace the instance (optional)](#resize-or-replace-the-instance-optional). Bootstrap recreates the managed service configuration.

1. Deploy or redeploy `OpenCodeLightsail` with the same bucket configuration and wait for bootstrap to finish. If the bucket already exists from a retained or prior deployment, import it into the stack first (see [Bucket access and existing buckets](#bucket-access-and-existing-buckets)) and check access after the deploy and drift check. Verify OpenCode is healthy. For `exposure=tailscale`, create or update the tagged auth key SecureString (default `/opencode-lightsail/<InstanceName>/tailscale-auth-key`) and let the deployment trigger upload the auth key object then the setup script matching this deployment's exact context at `tailscale/<InstanceName>/auth-key` and `tailscale/<InstanceName>/tailscale-setup.sh`; first-boot `apply` runs automatically after bootstrap health and cron. Wait for deployment and bootstrap completion/failure in `/var/log/opencode-bootstrap.log` (do not race it merely because SSH is available); refresh the key/objects if the SecureString was missing or stale, remembering a value-only Parameter Store change does not re-run the trigger, and delete the old Tailscale device first if restoring onto a replacement to avoid duplicate identity. See [Tailscale exposure](#tailscale-exposure).
2. SSH in, stop OpenCode, and list available backups:

```bash
sudo systemctl stop opencode.service
aws s3 ls s3://<BucketName>/backups/ --region eu-west-2
```

3. Copy and install the chosen database backup, preserving ownership for `ubuntu`:

```bash
sudo aws s3 cp s3://<BucketName>/backups/opencode-db-<STAMP>.db /tmp/opencode-restore.db --region eu-west-2
sudo sqlite3 /tmp/opencode-restore.db 'PRAGMA integrity_check;'
sudo chown ubuntu:ubuntu /tmp/opencode-restore.db
sudo chmod 0600 /tmp/opencode-restore.db
sudo install -d -m 0700 -o ubuntu -g ubuntu /home/ubuntu/.local/share/opencode
sudo mv /home/ubuntu/.local/share/opencode/opencode.db /home/ubuntu/.local/share/opencode/opencode.db.pre-restore 2>/dev/null || true
sudo rm -f /home/ubuntu/.local/share/opencode/opencode.db-wal /home/ubuntu/.local/share/opencode/opencode.db-shm
sudo install -m 0600 -o ubuntu -g ubuntu /tmp/opencode-restore.db /home/ubuntu/.local/share/opencode/opencode.db
```

`PRAGMA integrity_check;` must return `ok` before you continue. If it does not, stop and pick another backup.

4. If a config archive is present, inspect it and extract only allowlisted non-secret config files (`opencode.json`, `opencode.jsonc`, `config.json`). Leave `service.json` and `cli.json` untouched. If no config archive exists for the stamp, skip this step:

```bash
sudo aws s3 cp s3://<BucketName>/backups/opencode-config-<STAMP>.tar.gz /tmp/opencode-config.tar.gz --region eu-west-2
sudo tar -tzf /tmp/opencode-config.tar.gz
sudo install -d -m 0700 -o ubuntu -g ubuntu /home/ubuntu/.config/opencode
sudo tar -xzf /tmp/opencode-config.tar.gz -C /home/ubuntu/.config/opencode
sudo chown -R ubuntu:ubuntu /home/ubuntu/.config/opencode
```

5. Remove temporary files, restart OpenCode, and verify health:

```bash
sudo rm -f /tmp/opencode-restore.db /tmp/opencode-config.tar.gz
sudo systemctl start opencode.service
sudo systemctl status opencode.service --no-pager
sudo bash -c 'set -a; . /opt/opencode/secrets.env; set +a; for i in $(seq 1 60); do if curl -fsS -u "opencode:${OPENCODE_PASSWORD}" http://127.0.0.1:49374/api/info; then exit 0; fi; sleep 2; done; exit 1'
```

If the health check fails, inspect the service log:

```bash
sudo journalctl -u opencode.service -n 100 --no-pager
```

Provider credentials stored inside the restored database may still require re-authentication if they were revoked downstream.

## Update OpenCode

Run the on-instance update script as root. Without an argument, `opencode upgrade` installs the latest release. With an argument, the script installs that version:

```bash
sudo /opt/opencode/bin/update.sh
sudo /opt/opencode/bin/update.sh 2.6.4
```

The script sources `/opt/opencode/bin/opencode-common.sh`, checks for root, reads `OPENCODE_PASSWORD` from `/opt/opencode/secrets.env`, and verifies the curl-layout binary at `/home/ubuntu/.opencode/bin/opencode`. It runs `opencode upgrade` as `ubuntu` with the correct `HOME` and `PATH` so the curl install method is detected. It verifies the resulting version, restarts `opencode.service`, polls the authenticated `/api/info` endpoint with a timeout, and exits non-zero with unit status and journal hints on failure.

Run a manual update in a browser SSH session as `ubuntu`:

```bash
ssh -i ~/.ssh/LightsailDefaultKey-eu-west-2.pem ubuntu@<PublicIp>
opencode upgrade
sudo systemctl restart opencode.service
sudo systemctl status opencode.service --no-pager
sudo journalctl -u opencode.service -n 100 --no-pager
```

Then run the authenticated health check from [Check server health](#check-server-health). Changing `opencodeVersion` in CDK context updates the instance's UserData in place without replacing the instance or rerunning bootstrap; the new version is only installed automatically on a fresh or intentionally replaced instance. Use this update script or the manual steps for an existing instance. `update.sh` is installed in both Caddy and Tailscale exposure modes and does not manage Tailscale Serve, auth keys, or tailnet devices.

### Change the server password

Rotating the password revokes every paired session because session tokens are signed with a key derived from the server password. Change it deliberately.

Stop the unit first, update OpenCode's managed service config, update the local and bucket secrets so bootstrap and health checks stay in sync, then start the unit and run the health check with the new password. Run the `opencode service set password` command as `ubuntu`.

```bash
sudo systemctl stop opencode.service
opencode service set password '<new-password>'
sudo sed -i "s/^OPENCODE_PASSWORD=.*/OPENCODE_PASSWORD=<new-password>/" /opt/opencode/secrets.env
sudo chown root:root /opt/opencode/secrets.env
sudo chmod 0600 /opt/opencode/secrets.env
sudo aws s3 cp /opt/opencode/secrets.env s3://<BucketName>/secrets.env --region eu-west-2
sudo systemctl start opencode.service
sudo systemctl status opencode.service --no-pager
sudo bash -c 'set -a; . /opt/opencode/secrets.env; set +a; curl -fsS -u "opencode:${OPENCODE_PASSWORD}" http://127.0.0.1:49374/api/info'
```

`opencode service set password` writes `/home/ubuntu/.config/opencode/service.json`. The managed service uses the password from that file. Bootstrap, health checks, and the update script use `/opt/opencode/secrets.env` and the bucket copy. Update all three deliberately. Preserve any provider keys in `secrets.env` when you edit it. The `sed` expression assumes one `OPENCODE_PASSWORD` line and a password without `/` or `&`, for example the output of `openssl rand -hex 32`.

## Teardown and redeploy

Before destroying the stack, run a final backup on the instance if you want state newer than the last nightly backup. This is manual and optional:

```bash
ssh -i ~/.ssh/LightsailDefaultKey-eu-west-2.pem ubuntu@<PublicIp>
sudo /opt/opencode/bin/backup-sync.sh
```

For `exposure=tailscale`, also clean up Tailscale ownership and key material before or after destroy as applicable:

```bash
sudo /opt/opencode/bin/tailscale-setup.sh remove
# Optional: fully log out the node, then delete the device in the Tailscale admin console
sudo tailscale logout
aws s3 rm s3://<BucketName>/tailscale/<InstanceName>/auth-key --region eu-west-2
aws s3 rm s3://<BucketName>/tailscale/<InstanceName>/tailscale-setup.sh --region eu-west-2
```

`remove` deletes only the owned Serve/Funnel handler and state file; never use `serve reset`, `funnel reset`, or `--reset`. Delete the old Tailscale device and revoke reusable keys in the Tailscale admin console, and delete local auth-key copies. Destroying the stack does not delete the tailnet node, revoke keys, or delete the bucket key or setup script objects.

Destroy the stack:

```bash
pnpm destroy --profile <your-profile>
```

`pnpm destroy` destroys the single `OpenCodeLightsail` stack. It removes the instance, static IP, Route 53 DNS record when present (Caddy mode only), and AutoSnapshots. The private bucket is retained and stays behind with `secrets.env`, database backups, config archives, and any Tailscale auth-key and setup-script objects left in it. Tailnet devices and Tailscale auth keys are outside the stack and are not cleaned up automatically. The stack has no termination protection.

To redeploy with the same durable state:

1. Import the retained bucket into the new stack before deploying (see [Bucket access and existing buckets](#bucket-access-and-existing-buckets)):

   ```bash
   pnpm cdk deploy --import-existing-resources --profile <your-profile>
   ```

2. Follow with a deploy using the same bucket configuration and context values such as `-c hostname=...`, then check drift:

   ```bash
   pnpm deploy --profile <your-profile>
   pnpm diff --profile <your-profile>
   ```

   Import does not validate property values. Check drift and bucket access after deploy. For Tailscale redeploy, include `-c exposure=tailscale -c tailscaleHostname=<device>.<tailnet>.ts.net -c dnsMode=manual` (and optional `tailscaleAccess`/`tailscaleHttpsPort`/`tailscaleAuthKeyParameterName`). Create the tagged auth key SecureString at the resolved parameter path (default `/opencode-lightsail/<InstanceName>/tailscale-auth-key`); the deployment trigger reads it and uploads the auth key object then the setup script rendered with the exact redeploy context at `tailscale/<InstanceName>/auth-key` and `tailscale/<InstanceName>/tailscale-setup.sh`. Wait for deployment and bootstrap completion/failure in `/var/log/opencode-bootstrap.log`; first boot runs `apply` automatically. Delete any old Tailscale device in the admin console before redeploying to avoid duplicate MagicDNS names.

3. Confirm the new instance has bucket access. If access is missing after the import or an instance replacement, run the manual grant from [Resize or replace the instance (optional)](#resize-or-replace-the-instance-optional) while bootstrap retries. The Tailscale loader and downloaded script also retry `AccessDenied` for 40×15s each and print the grant command on timeout; the loader additionally retries a missing setup script for 20×15s while the deployment trigger uploads it.
4. Bootstrap fetches the existing `secrets.env` and reuses the same `OPENCODE_PASSWORD`.
5. The new stack gets a new `PublicIp`. In Caddy manual DNS mode, update the `A` record to the new `PublicIp`; Caddy Route 53 mode updates the record automatically. Tailscale Serve/Funnel needs no public DNS record (Funnel uses `*.ts.net` DNS).
6. If you need OpenCode sessions/config, restore manually from the bucket backups using [Restore state from bucket backups](#restore-state-from-bucket-backups).

Redeploying without importing the retained bucket first attempts to create a bucket with the same default name in the new stack and fails.

Only if you intend to decommission the retained bucket after the stack is destroyed, purge its objects and delete it manually:

```bash
aws s3 rm s3://<BucketName> --recursive --region eu-west-2
aws lightsail delete-bucket --bucket-name <BucketName> --force-delete --region eu-west-2
```

Deleting the bucket permanently loses `secrets.env`, all backups, and any remaining Tailscale auth-key and setup-script objects. A later fresh deploy with a newly created bucket generates a fresh password; for Tailscale exposure, create the Parameter Store SecureString before deploying and the deployment trigger uploads the auth key object then the setup script so first boot can run `apply` unattended.

## Cost levers

- **Instance bundle (`bundleId`):** Defaults to `medium_3_0`. A smaller Lightsail bundle lowers the monthly price if builds fit. A larger bundle adds memory and CPU. Changing `bundleId` or `blueprintId` replaces the instance.
- **Bucket size and retention:** The `OpenCodeLightsail` private bucket uses Lightsail `small_1_0`. Keep `backupRetentionDays` modest, with a default of 30, to cap the number and size of database and config artifacts retained locally and in the bucket. Workspace git repositories are not backed up here. Their canonical backup is upstream git.
- **DNS mode:** `manual` creates no DNS resources in the stack. `route53` creates one A record in an existing hosted zone and is available only with `exposure=caddy` (rejected under Tailscale). Standard Route 53 query and hosted zone charges apply if you do not already pay for that zone.
- **Tailscale exposure:** Tailscale mode still uses the same Lightsail instance, static IP, private bucket, and AutoSnapshots, but opens only TCP 22 and creates no Route 53 record. It avoids Caddy's public 80/443 inbound ports; Tailscale account/plan costs and Funnel availability are outside the stack.
- **Snapshots and static IP:** Automatic daily snapshots use the Lightsail default seven-day window and are deleted with the instance; they are not durable across stack deletion. Extra manual snapshots or additional instances add cost. The static IP has no extra charge while it is attached to a running instance. Destroying the stack releases it; redeploy creates a new one.
