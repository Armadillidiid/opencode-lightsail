# Runbook

Use this runbook to deploy, inspect, back up, restore, update, and destroy a deployment. Run commands on the instance through SSH unless a step says otherwise. Replace placeholders such as `<PublicIp>`, `<Hostname>`, and `<BucketName>` with your stack outputs.

## Before you deploy

- Use Node.js 24 and pnpm 11.
- Install AWS CLI v2 with credentials for the target account.
- Set `CDK_DEFAULT_ACCOUNT` to the target account ID. `CDK_DEFAULT_REGION` is optional and defaults to `eu-west-2`.
- Bootstrap CDK in that account and region: `pnpm cdk bootstrap aws://$CDK_DEFAULT_ACCOUNT/${CDK_DEFAULT_REGION:-eu-west-2}`.
- A fresh deployment creates the private Lightsail bucket in the `OpenCodeLightsail` stack. If a retained bucket from an earlier deployment or another prior bucket already exists, import it into `OpenCodeLightsail` first. See [Bucket access and existing buckets](#bucket-access-and-existing-buckets).
- Get the regional Lightsail default key pair for SSH. Download it from the Lightsail console if needed.
- For the default `exposure=caddy` mode, prepare a DNS zone for `hostname`. Use any provider in manual mode. Use a Route 53 hosted zone ID for `dnsMode=route53`.
- For `exposure=tailscale`, prepare the tailnet. Enable MagicDNS and HTTPS Certificates. Define `tag:opencode-lightsail` with `tagOwners`. Grant tailnet access to the chosen HTTPS port. Decide whether Funnel is allowed. See [Tailscale exposure](#tailscale-exposure). Also create a tagged auth key and store it in an operator-managed Parameter Store SecureString before you deploy. The default path is `/opencode-lightsail/<InstanceName>/tailscale-auth-key`. Use your `tailscaleAuthKeyParameterName` override if set. Tailscale mode uses no public DNS record, Route 53 hosted zone, or Caddy setup.

## Configure and deploy

### Configuration reference

Every setting has a default. Override any key with `-c key=value`.

| Key                             | Default                                                 | Purpose                                                                                                                                                          |
| ------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hostname`                      | `opencode.example.com`                                  | Public FQDN without a scheme for Caddy mode. Validated and unused for Tailscale mode.                                                                            |
| `instanceName`                  | `opencode-lightsail`                                    | Lightsail resource name prefix.                                                                                                                                  |
| `bundleId`                      | `medium_3_0`                                            | Instance size. Changing it replaces the instance.                                                                                                                |
| `blueprintId`                   | `ubuntu_24_04`                                          | OS image. Changing it replaces the instance.                                                                                                                     |
| `availabilityZone`              | `<region>a`                                             | Availability zone in the resolved region.                                                                                                                        |
| `opencodeVersion`               | `2.6.4`                                                 | Pinned OpenCode version installed at first boot.                                                                                                                 |
| `dnsMode`                       | `manual`                                                | `manual` creates no DNS resources. `route53` creates an A record in Caddy mode only.                                                                             |
| `tlsMode`                       | `auto`                                                  | `auto` enables Caddy automatic HTTPS for `hostname`. `http` serves plain HTTP on port 80. Caddy only. `http` is rejected with Tailscale.                         |
| `hostedZoneId`                  | none                                                    | Required when `dnsMode=route53` in Caddy mode only. Route 53 hosted zone ID.                                                                                     |
| `recordName`                    | `<hostname>`                                            | Optional Route 53 record FQDN. Used only when `dnsMode=route53` and `exposure=caddy`.                                                                            |
| `bucketName`                    | `opencode-lightsail-<account>`                          | Private retained bucket in `OpenCodeLightsail`. Independent of `instanceName`.                                                                                   |
| `backupRetentionDays`           | `30`                                                    | Days to keep local and bucket backups. Accepts an integer from 1 to 3650.                                                                                        |
| `exposure`                      | `caddy`                                                 | `caddy` uses public Caddy by default. `tailscale` uses Tailscale Serve or Funnel.                                                                                |
| `tailscaleHostname`             | none                                                    | Required when `exposure=tailscale`. MagicDNS FQDN `<device>.<tailnet>.ts.net`.                                                                                   |
| `tailscaleAccess`               | `serve`                                                 | `serve` uses tailnet HTTPS. `funnel` uses public HTTPS. `funnel` is rejected when `exposure=caddy`.                                                              |
| `tailscaleHttpsPort`            | `443`                                                   | `443`, `8443`, or `10000` for Tailscale Serve or Funnel. Ignored for `caddy`.                                                                                    |
| `tailscaleAuthKeyParameterName` | `/opencode-lightsail/<InstanceName>/tailscale-auth-key` | Optional Parameter Store parameter name or path override for the Tailscale auth key SecureString. Public name only, never the secret value. Ignored for `caddy`. |

The deployment account comes from `CDK_DEFAULT_ACCOUNT` and is required. The region comes from `CDK_DEFAULT_REGION` and defaults to `eu-west-2`. The availability zone defaults to `<region>a` and must belong to the resolved region.

Additional validation rules:

- `tailscaleHostname` is required when `exposure=tailscale`. It must be lowercase `<single-device-label>.<single-tailnet-label>.ts.net`. It must match the tailnet's MagicDNS suffix. Do not include a scheme or trailing dot. It is validated but ignored when `exposure=caddy`.
- `exposure=tailscale` requires `dnsMode=manual` and rejects `tlsMode=http`. `tlsMode` defaults to `auto`. The value is accepted but unused because Caddy is not installed. `exposure=caddy` rejects `tailscaleAccess=funnel`. Other valid Tailscale fields are accepted and ignored. Malformed Tailscale values are rejected in every mode.
- `tailscaleAccess` is `serve` or `funnel`. `tailscaleHttpsPort` accepts only `443`, `8443`, or `10000`, as an integer or an all-digit string. Tailscale Serve and Funnel use the same port.
- `tailscaleAuthKeyParameterName` is optional public configuration naming the Parameter Store SecureString. It must be a valid parameter name or path of letters, digits, `.`, `_`, `-`, and `/`. It can be at most 1011 characters. It cannot contain empty, `.`, or `..` segments. Invalid overrides are rejected during configuration validation. The default is `/opencode-lightsail/<InstanceName>/tailscale-auth-key`. It is validated in every mode and ignored for `caddy`.
- Never put a Tailscale auth key value in CDK context. Only the keys listed above are read. An unknown key such as `tailscaleAuthKey` is ignored. Tailscale deployments read the SecureString with decryption and upload the auth key object first and the setup script object second through a deployment trigger. If the parameter is missing or unreadable, the deployment fails with an actionable message naming the parameter. Fresh deployments need no manual bucket upload or SSH `apply`. See [Tailscale exposure](#tailscale-exposure).

The default bucket name is deterministic at `opencode-lightsail-<account>` and does not change when `instanceName` changes. The single `OpenCodeLightsail` stack creates the instance and the private retained bucket. Declarative `ResourcesReceivingAccess` grants the instance access. `pnpm deploy` deploys the stack for a fresh install. Import an existing retained bucket first. See [Bucket access and existing buckets](#bucket-access-and-existing-buckets).

The deploy prints five outputs in every mode: `PublicIp`, `BucketName`, `Hostname`, `InstanceName`, and `OpenCodeUrl`.

- In default Caddy mode, `Hostname` is `hostname` and `OpenCodeUrl` is `https://<hostname>`. Caddy serves that URL once DNS points the hostname at the static IP. With `-c tlsMode=http`, Caddy serves plain HTTP on port 80 and the stack outputs `OpenCodeUrl = http://<PublicIp>`.
- In Tailscale mode, `Hostname` is `tailscaleHostname` and `OpenCodeUrl` is `https://<tailscaleHostname>`. When the port is not 443, it is `https://<tailscaleHostname>:<tailscaleHttpsPort>`. These outputs describe the intended endpoint. They become live only after the deployment trigger uploads the auth key object and setup script object and first-boot `tailscale-setup.sh apply` succeeds on the instance.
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

`hostedZoneId` is required when `dnsMode=route53`. In `manual` mode no DNS resources are created. CDK ignores supplied DNS settings. The Route 53 record points the record name at the stack static IP.

### Bucket access and existing buckets

A fresh `pnpm deploy` creates the private bucket in the single `OpenCodeLightsail` stack. It sets `ResourcesReceivingAccess: [instance.instanceName]`, private `AccessRules`, bundle `small_1_0`, and retain policies. CloudFormation applies the access declaration as the bucket and instance are created, so no manual grant is required. `fetch-secrets.sh` retries while the bucket becomes reachable and access propagates.

If a retained bucket from an earlier deployment or another prior bucket already exists, import it into `OpenCodeLightsail` before deploying:

```bash
pnpm cdk deploy --import-existing-resources --profile <your-profile>
```

Use `pnpm cdk import --profile <your-profile>` instead only when the `OpenCodeLightsail` stack already exists and you are adopting a resource into it. The bucket name must match the configured `bucketName`, default `opencode-lightsail-<account>`. The stack keeps the bucket with `DeletionPolicy: Retain` and `UpdateReplacePolicy: Retain`.

Import does not validate property values and does not apply template updates. After import, run a follow-up deploy and check drift and bucket access before relying on the instance:

```bash
pnpm deploy --profile <your-profile>
pnpm diff --profile <your-profile>
aws lightsail get-buckets --region eu-west-2
```

Wait for bootstrap and verify access on the instance. If the access declaration did not apply to the imported bucket and bootstrap is still retrying on `AccessDenied`, apply the manual grant in [Resize or replace the instance (optional)](#resize-or-replace-the-instance-optional).

### Update an existing instance after a config change

CloudFormation updates the `AWS::Lightsail::Instance` `UserData` and `Networking.Ports` properties in place. Changing `exposure`, `tailscaleHostname`, `tailscaleAccess`, `tailscaleHttpsPort`, the Tailscale setup script or loader content, or other UserData-rendering config does not replace the instance. The same instance name, static IP, root disk, Workspace, local backups, and Tailscale node state remain. CloudFormation does not rerun cloud-init, user data, or bootstrap on that update. The running instance keeps its old rendered `/usr/local/sbin/opencode-user-data.sh`, `/usr/local/sbin/opencode-bootstrap.sh`, and `/opt/opencode/bin/tailscale-setup.sh` loader and hash expectation. It also keeps its old firewall and service state until you sync the newly rendered files and run the loader. The old loader rejects a bucket setup script with a different SHA-256 until you sync the loader and runtime.

Take a snapshot and run a final backup before changing anything. Deploy the updated stack first. Then choose one of two paths.

1. **Update the existing instance in place.** This is the recommended path.
   - Extract or render the newly deployed UserData with the exact CDK account, region, and context. Sync the newly rendered loader, user-data, and bootstrap files from the deployed stack template to the same paths and modes. At minimum sync `/usr/local/sbin/opencode-user-data.sh`, `/usr/local/sbin/opencode-bootstrap.sh`, the relevant bootstrap script, and `/opt/opencode/bin/tailscale-setup.sh`. Sync changed MOTD, helper, and systemd files as needed. Do not rerun the full bootstrap unnecessarily for a config-only update. Rerun it only when you change installed-system state that the synced files do not cover.
   - For a changed Serve or Funnel handler, including hostname, access mode, or port, clear the old handler first. Run `sudo /opt/opencode/bin/tailscale-setup.sh remove` while the old loader and script are valid, or intentionally replace the instance. Then sync the new rendered loader. Run `sudo /opt/opencode/bin/tailscale-setup.sh apply`, or `apply --reauth` for an already enrolled node when identity or auth changed. `apply` refuses state and handler mismatches. It never silently downgrades Funnel to Serve.
   - For a Caddy-to-Tailscale or Tailscale-to-Caddy exposure change, sync the new rendered entry-point files. Install and run the Tailscale loader and `apply` for Tailscale, or remove Tailscale and install and start Caddy for Caddy. Stop and disable the old mode's service. The instance itself, its IP, and its disk are preserved.
   - Verify with the status and health commands below. Confirm the deployed firewall port state matches.
2. **Intentionally replace the instance.** Use [Resize or replace the instance (optional)](#resize-or-replace-the-instance-optional) when you want a clean first boot instead of syncing files. A replacement runs the new rendered bootstrap automatically. It loses the root disk, Workspace, local backups, and Tailscale node state.

The deployment trigger re-runs when the handler, rendered script, public configuration, the public `tailscaleAuthKeyParameterName`, or rendered UserData changes. It uploads the current Parameter Store value and the matching setup script and auth key. Changing only the Parameter Store value does not change the fingerprint and does not re-run the trigger. This is accepted design. The next actual trigger reads the latest value.

### Resize or replace the instance (optional)

Changing `bundleId` or `blueprintId` in CDK context replaces the Lightsail instance. Changing `instanceName` also replaces the instance and derives a different Tailscale object path. A deliberate delete and recreate likewise replaces it. These are the intentional-replacement paths. By contrast, changing `exposure`, `bucketName`, `tailscaleHostname`, `tailscaleAccess`, `tailscaleHttpsPort`, the Tailscale setup script or loader content, or other UserData inputs updates the existing instance's `UserData` and `Networking.Ports` in place. It does not replace the instance or rerun bootstrap. Use [Update an existing instance after a config change](#update-an-existing-instance-after-a-config-change) for those changes. Or intentionally replace it with one of the replacement changes above. A replacement runs the new bootstrap automatically. The deployment trigger re-run conditions are in [Update an existing instance after a config change](#update-an-existing-instance-after-a-config-change). A same-name replacement likely does not re-apply bucket access automatically. This path is optional and manual.

Before intentionally replacing, snapshot and run a final backup. Delete the old Tailscale device in the admin console, or run `sudo tailscale logout` and then delete it. Plan to restore data afterward. Replacement loses the root disk, Workspace, local backups, and Tailscale node state. Grant the new instance bucket access promptly:

```bash
aws lightsail set-resource-access-for-bucket \
  --bucket-name <BucketName> \
  --resource-name <InstanceName> \
  --access allow \
  --region <region>
```

Replace `<region>` with the deployment region, `eu-west-2` by default. Run the command as soon as the new instance exists while `opencode-secrets.service` and `fetch-secrets.sh` retry. Bootstrap retries `head-bucket` for up to 10 minutes and retries `AccessDenied` while access propagates. If first boot times out because the grant was late, grant access and then replace or recover the instance as appropriate. Do not assume that the retry loop resumes after bootstrap fails. Check `/var/log/opencode-bootstrap.log` and `opencode-secrets.service` state.

The bucket retains `secrets.env` and OpenCode database and config backups across replacement. The replacement instance reuses the same password and can restore OpenCode state manually over SSH. See [Restore state from bucket backups](#restore-state-from-bucket-backups). Workspace `/home/ubuntu/workspace` is not backed up by the stack. Its canonical backup is upstream git. AutoSnapshots belong to the old instance and are deleted when it is replaced. Run a final backup before replacing if you need state newer than the last nightly backup.

For an intentional Tailscale replacement, run `sudo /opt/opencode/bin/tailscale-setup.sh remove` on the old instance if it is reachable. Then delete or deauthorize the old Tailscale device in the admin console before deploying, or choose a new `tailscaleHostname`. Log out or delete the old device before replacement to avoid a suffixed or duplicate MagicDNS name. Setup verifies the exact hostname, tag, and tailnet suffix and refuses to configure Serve on a mismatch. Store a fresh tagged auth key in the configured Parameter Store SecureString if the previous key was single-use or consumed. The deployment trigger reads the SecureString and uploads the auth key object first, then the setup script for the replacement's exact CDK context. If only the parameter value changed, refresh the bucket auth-key object manually or change a trigger input before redeploying. The next actual trigger reads the latest value. Wait for bootstrap completion or failure in `/var/log/opencode-bootstrap.log`. First boot runs `apply` automatically. The loader retry and hash rules are in [Prerequisites](#prerequisites).

### Tailscale exposure

`exposure=tailscale` is optional. It replaces Caddy with Tailscale Serve for tailnet HTTPS or explicit Tailscale Funnel for public HTTPS. OpenCode still listens only on `127.0.0.1:49374`. Caddy is not installed or configured. The Lightsail firewall opens only inbound TCP 22. No Route 53 record is created. The stack still has one instance, one static IP, one private retained bucket, and the same five outputs. `Hostname` and `OpenCodeUrl` use `tailscaleHostname`.

| Mode                                           | Entry point                      | Inbound Lightsail TCP | DNS and TLS                               | Access control                         |
| ---------------------------------------------- | -------------------------------- | --------------------- | ----------------------------------------- | -------------------------------------- |
| `exposure=caddy` by default                    | Caddy on public ports 80 and 443 | 22, 80, 443           | `manual` or `route53`, Caddy certificates | OpenCode auth                          |
| `exposure=tailscale`, `tailscaleAccess=serve`  | Tailscale Serve on tailnet HTTPS | 22 only               | `manual` only, Tailscale certificate      | Tailnet grants and ACLs, OpenCode auth |
| `exposure=tailscale`, `tailscaleAccess=funnel` | Tailscale Funnel on public HTTPS | 22 only               | `manual` only, Tailscale certificate      | Anyone with the URL and OpenCode auth  |

#### Prerequisites

- Use a Tailscale tailnet with admin access. `tailscaleHostname` must be exact `<device-label>.<tailnet-label>.ts.net` with lowercase DNS labels, one tailnet label, no scheme, and no trailing dot. It is not the CDK `hostname` value. Use an existing MagicDNS suffix.
- Enable **MagicDNS** and **HTTPS Certificates** for the tailnet in the Tailscale admin console. Setup checks `.CertDomains` before Serve or Funnel and fails closed if no certificate domain covers `tailscaleHostname`.
- Define the node tag `tag:opencode-lightsail` and grant tailnet access to the chosen HTTPS port. Setup verifies the node has this tag and that MagicDNS matches the configured suffix. This example policy fragment is for the admin console. Adapt it to your tailnet. The stack never edits tailnet policy:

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

Adjust the grant source, destination port, and `nodeAttrs` for your policy. The destination port is `443`, `8443`, or `10000`. Omit the Funnel node attribute unless you intend to use Funnel. Public Funnel access is not protected by tailnet grants and is gated only by OpenCode authentication.

- Create a tagged auth key in the Tailscale admin console for `tag:opencode-lightsail`. Use a preauthorized, non-ephemeral key, preferably single-use with a short expiry. Save it locally as `tailscale-auth.key` with mode `0600`. Store it as an operator-managed Parameter Store SecureString in the deployment account and region. The default parameter path is `/opencode-lightsail/<InstanceName>/tailscale-auth-key`. Override only the public name or path with optional `-c tailscaleAuthKeyParameterName=...`:

  ```bash
  chmod 0600 tailscale-auth.key
  aws ssm put-parameter \
    --name /opencode-lightsail/<InstanceName>/tailscale-auth-key \
    --type SecureString --value file://tailscale-auth.key --region <region>
  ```

  Use `--overwrite` only when rotating. The parameter is operator-managed. Use the default AWS-managed `aws/ssm` key because the stack creates no SSM parameter, no `kms:Decrypt` policy statement, and no customer-managed KMS key resource. Never put the auth key value in CDK context, user data, templates, outputs, `secrets.env`, MOTD, logs, or backups. Never pass key material on a command line or print it. The stack does not accept a `tailscaleAuthKey` value context key because unknown context keys are ignored. Only `tailscaleAuthKeyParameterName` is read as public config.

- Tailscale deployments render the full `tailscale-setup.sh` at synthesis time. A Tailscale-only deployment trigger runs after the bucket exists. It first reads the configured SecureString with `WithDecryption: true`. It fails fast before creating any bucket credential if the parameter is missing, empty, non-SecureString, or unreadable, including KMS decrypt failures. The trigger creates an ephemeral Lightsail bucket access key with `lightsail:CreateBucketAccessKey`. It uses that key's explicit credentials to upload the auth key object to `s3://<BucketName>/tailscale/<InstanceName>/auth-key` first. It uploads the exact setup script to `s3://<BucketName>/tailscale/<InstanceName>/tailscale-setup.sh` second.
- Both S3 PutObject uploads wrap bounded exponential backoff with small jitter. The total retry budget across the invocation is about 42 seconds. The retries cover newly created Lightsail access key propagation with `InvalidAccessKeyId` and safe transient network or 5xx errors. Non-retryable `AccessDenied`, `SignatureDoesNotMatch`, `NoSuchBucket`, and `PermanentRedirect` fail immediately.
- The trigger always attempts to delete the ephemeral access key with `lightsail:DeleteBucketAccessKey` in a `finally` block. Lightsail buckets do not support IAM-role writes or bucket-policy writes and allow at most two access keys per bucket. The Lambda and trigger timeout is 120 seconds to cover the retry budget plus cleanup. A SecureString read, credential, upload, or post-upload cleanup failure fails the deployment. If cleanup fails after a successful upload, deployment fails with a manual `aws lightsail delete-bucket-access-key --bucket-name <BucketName> --access-key-id <AccessKeyId> --region <region>` command. If cleanup fails after an upload failure, the upload error is preserved and the cleanup failure is logged. If a deployment fails during cleanup of its ephemeral bucket access key, manually remove that key ID from the Lightsail bucket permissions. Lightsail buckets allow at most two access keys, so leaked keys can block later deployments.
- The packaged Node.js 26 TypeScript handler asset's generated `config.json` carries only public configuration. Logs include only safe metadata such as bucket name and access key ID. They never log the auth key or ephemeral secret access key. Its execution role can call `ssm:GetParameter` only on the configured parameter ARN. It can call `lightsail:CreateBucketAccessKey` and `lightsail:DeleteBucketAccessKey` only on the exact bucket ARN resolved from the bucket's CloudFormation `BucketArn` attribute. That ARN ends in a bucket UUID, not the bucket name. The role has no `s3:PutObject` permission and no bucket policy. No `kms:Decrypt` statement or customer-managed KMS key resource is used. The default AWS-managed `aws/ssm` key handles SecureString decryption through `GetParameter` for IAM principals in the account. Trigger re-run conditions are in [Update an existing instance after a config change](#update-an-existing-instance-after-a-config-change).
- User data installs only a root-owned loader at `/opt/opencode/bin/tailscale-setup.sh` with mode `0750`. The loader downloads the configured script from `s3://<BucketName>/tailscale/<InstanceName>/tailscale-setup.sh` into a fresh root-only temporary directory. It verifies the object's SHA-256 against the deployment on every invocation, passes the arguments through, and removes the temporary copy on exit. It never caches the script, so updates come from the bucket only when the hash matches the deployment. It retries a missing object at HTTP 404 for 20×15s, about 5 minutes, while deployment uploads it. It retries `AccessDenied` for 40×15s while bucket access propagates. It rejects a SHA-256 mismatch without executing the stale script. It prints the exact upload command on a missing or stale object and prints the manual grant command on timeout. The loader never deletes bucket objects.
- `apply` installs or upgrades Tailscale from the official Tailscale Ubuntu apt repository and requires version `>=1.52.0`. It enables and starts `tailscaled.service`. It enrolls the node with `tag:opencode-lightsail` if the node `NeedsLogin` or you pass `--reauth`. It verifies the exact DNS name, tags, MagicDNS suffix, and certificate coverage. It then creates or adopts the Serve or Funnel handler. If the node is already `Running` and verified and `--reauth` is not given, it does not call `tailscale up` or fetch the auth key. `apply` and `remove` take an exclusive non-blocking `flock` on `/run/opencode-tailscale.lock`. Concurrent commands fail with `another tailscale-setup command is running; wait for it to finish`. `status` is read-only and unlocked but still uses the loader to fetch and verify the script.
- The trigger uploads `s3://<BucketName>/tailscale/<InstanceName>/auth-key` first from Parameter Store. It uses an ephemeral Lightsail bucket access key that it deletes in `finally`. That access key is not the bucket auth-key object. The downloaded `tailscale-setup.sh` deletes only the bucket auth-key object itself after enrollment succeeds. The node must be verified Running with the expected identity, tag, hostname, and DNS, and Serve or Funnel configuration must succeed. On success it runs `aws s3 rm s3://<BucketName>/tailscale/<InstanceName>/auth-key --region <region>`. It leaves the object in place on failure, never reads or modifies Parameter Store, and never deletes the setup script object. Deletion failure is a warning naming the object for manual cleanup. Fresh deployments need no manual S3 upload.
- The standalone `pnpm render:tailscale-setup` command remains available for offline inspection or manual recovery. Do not use it for normal deployment:

  ```bash
  CDK_DEFAULT_ACCOUNT=<account> CDK_DEFAULT_REGION=<region> \
    pnpm render:tailscale-setup \
    -c exposure=tailscale -c tailscaleHostname=<device>.<tailnet>.ts.net \
    > tailscale-setup.rendered.sh
  ```

  Include `-c instanceName=...`, `-c bucketName=...`, `-c tailscaleAccess=funnel`, and `-c tailscaleHttpsPort=8443`, or `10000`, when inspecting the exact deployment output. The object path is derived from `instanceName`, so deployments sharing the account-scoped default bucket do not collide. The setup script object is public configuration with no secrets. The deployment trigger manages it. The trigger, setup script, and backups never delete it automatically.
- Only tagged auth keys are supported. OAuth client enrollment, Headscale and `--login-server`, custom Tailscale domains, and multi-label tailnet suffixes are not supported.
- `tailscale-setup.sh apply` installs or upgrades the official Tailscale package and requires version `>=1.52.0`. The instance needs outbound access to Tailscale control and DERP servers. Default Lightsail egress works for this. Inbound UDP 41641 is not opened. Tailscale uses its outbound tunnel, NAT traversal, and DERP.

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

Tailscale mode requires `dnsMode=manual`, the default, and rejects `dnsMode=route53` and `tlsMode=http`. `tailscaleHttpsPort` accepts only `443`, `8443`, or `10000`. Both Serve and Funnel use it. `OpenCodeUrl` includes `:8443` or `:10000` when the port is not 443. Changing `exposure`, `tailscaleHostname`, `tailscaleAccess`, or `tailscaleHttpsPort` updates `UserData` and `Networking.Ports` in place without replacing the instance or rerunning bootstrap. Follow [Update an existing instance after a config change](#update-an-existing-instance-after-a-config-change) to sync the newly rendered files and run the loader. You can also intentionally replace the instance after you clean up the old Tailscale device. Changing `tailscaleAuthKeyParameterName` changes the trigger input. The trigger re-runs and uploads the auth key and setup script from the new parameter without by itself changing user data.

#### Fresh deployment: deploy and verify (automated priming)

A fresh Tailscale deployment needs no manual S3 upload and no SSH `apply` step. Prepare the Parameter Store SecureString from [Prerequisites](#prerequisites), then deploy. The deployment trigger runs after the bucket exists, reads the SecureString with decryption, uploads the auth key object first and the setup script object second. It fails the stack deployment with an actionable message naming the parameter if the parameter is missing or unreadable. Bootstrap enables OpenCode and cron, then runs the loader's `apply` automatically. Do not race bootstrap merely because SSH works. Wait until the deployment finishes and first boot reaches completion or failure in `/var/log/opencode-bootstrap.log`. The loader retry, hash, and lock rules are in [Prerequisites](#prerequisites).

1. Deploy the stack with `exposure=tailscale` as above.
2. Wait for stack deployment and bootstrap to finish. On a Parameter Store error, fix the SecureString or its access and redeploy. On a first-boot failure, inspect the bootstrap log. Until setup completes, the MOTD prints `Tailscale Serve not configured` with recovery instructions instead of a dead URL. See [Login MOTD](#login-motd). The stack outputs `Hostname` and `OpenCodeUrl` describe the intended endpoint and become live only after first-boot `apply` succeeds.

   ```bash
   ssh -i ~/.ssh/LightsailDefaultKey-<region>.pem ubuntu@<PublicIp> \
     'sudo tail -n 200 /var/log/opencode-bootstrap.log'
   ```

3. Inspect status only for recovery when setup failed or you are rotating the key:

   ```bash
   ssh -i ~/.ssh/LightsailDefaultKey-<region>.pem ubuntu@<PublicIp> \
     'sudo /opt/opencode/bin/tailscale-setup.sh status'
   ```

   Recovery after a failed enrollment, expired key, or rotation starts with the Parameter Store SecureString. Update it. Then overwrite the bucket auth-key object manually or change a trigger input such as `tailscaleAuthKeyParameterName` and redeploy. Run `sudo /opt/opencode/bin/tailscale-setup.sh apply`, or `apply --reauth` for an already enrolled node. Because changing only the Parameter Store value does not re-run the trigger, a plain redeploy will not refresh the bucket object. Keep the setup script object in the bucket while the deployment remains active or may be replaced. `apply`, `remove`, and `status` fetch it through the loader. The deployment trigger re-uploads a matching object when its inputs change. See [Update an existing instance after a config change](#update-an-existing-instance-after-a-config-change). Delete the object when rolling back or decommissioning. Deleting the auth key does not deauthorize the node or remove Serve or Funnel. Manage node access by deleting the device in the Tailscale admin console.

#### Verify Tailscale Serve or Funnel

Check the Lightsail firewall. Tailscale mode opens only TCP 22. Public ports 80 and 443 are closed and refused. No Caddy is installed.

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

Expect `BackendState` = `Running`, `Self.DNSName` matching `tailscaleHostname` ignoring the trailing dot, `Self.Tags` containing `tag:opencode-lightsail`, `CurrentTailnet.MagicDNSSuffix` matching the configured suffix, `CertDomains` covering `tailscaleHostname`, and Tailscale `>=1.52.0`. The state file `/opt/opencode/tailscale-serve.state` is root-owned with mode `0600`. It looks like:

```text
{"version":1,"hostname":"box.tail1234.ts.net","hostport":"box.tail1234.ts.net:443","port":443,"access":"serve","target":"http://127.0.0.1:49374"}
```

Live Serve status should show the exact handler at that hostport and port with `HTTPS == true`. `.AllowFunnel[hostport]` is `true` only for Funnel. The handler target is always `http://127.0.0.1:49374`. Never run `tailscale serve reset`, `tailscale funnel reset`, or legacy `--reset`. Setup preserves unrelated handlers and ports.

Verify access from a granted tailnet device with the URL from `OpenCodeUrl` or the MOTD:

```bash
curl -fsS https://box.tail1234.ts.net
```

For Serve, also confirm that an ungranted tailnet device and the public internet are denied by timeout or refusal. An ungranted device should not reach the handler. Public `http://<PublicIp>` and `https://<PublicIp>` must be refused because only TCP 22 is open. OpenCode authentication still protects the UI after network reachability. For Funnel, anyone with the public URL can reach OpenCode as long as Funnel is active. Verify public reachability deliberately and confirm the Funnel warning in the MOTD. A reboot should leave Serve registered through Tailscale's `--bg` persistence without rerunning bootstrap. Verify `tailscaled.service` and the Serve status.

Serve proxy throughput can be lower than Caddy. Check a transfer from a tailnet device. If throughput is insufficient, use the [SSH loopback tunnel](#connect-from-a-local-tui) fallback or roll back to Caddy.

#### Funnel warning and admin approval

Tailscale Funnel exposes OpenCode to the public internet, not just the tailnet. Anyone with the URL can reach the OpenCode login page. Only OpenCode authentication stops them. Tailnet ACLs and grants do not protect a Funnel endpoint. Tailscale advises against Funnel for sensitive data. Use it only when public exposure is explicitly required.

Funnel requires the node attribute or admin enablement for the node, MagicDNS, HTTPS Certificates, and a supported port: `443`, `8443`, or `10000`. `--yes` only suppresses local Tailscale CLI prompts. It cannot grant tailnet admin or node-attribute approval. Setup prints the public-access warning before Funnel registration. If the Funnel command runs but `.AllowFunnel[hostport]` does not become `true`, for example when approval is still pending, setup fails without writing the ownership state file. It prints the Funnel prerequisites. The MOTD prints the Funnel public warning only when Funnel is configured and live `AllowFunnel` is active. Turning Funnel off requires explicit `remove` or an intentional replacement. A config-only update to `tailscaleAccess=serve` updates the stack in place but does not rerun bootstrap or touch the running handler. Setup never silently downgrades a live public handler to Serve.

#### Diagnostics and recovery

Before you change anything, inspect setup output, state, Tailscale service logs, and connectivity:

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

- **Missing setup script at HTTP 404 or SHA-256 mismatch.** The deployment trigger uploads the auth key object and then the setup script automatically during stack deployment. It fails the deployment on SecureString read or upload failure. The loader retry and hash rules are in [Prerequisites](#prerequisites). A missing object prints the exact `s3://<BucketName>/tailscale/<InstanceName>/tailscale-setup.sh` URI plus the render and upload commands. A mismatch prints the observed and expected SHA-256 and the same upload instructions. Check the stack deployment events first. A template or config change updates the stack in place without rerunning bootstrap. An existing instance keeps its old loader and expected SHA-256. It rejects the newly uploaded script until the loader is synced. To recover without replacement, sync the newly rendered loader, user-data, and bootstrap files from the deployed stack template. See [Update an existing instance after a config change](#update-an-existing-instance-after-a-config-change). Or render with the exact CDK context and upload a script matching the loader currently installed. Then rerun `sudo /opt/opencode/bin/tailscale-setup.sh apply`. The loader never caches or executes a mismatched object. Intentional replacement is the alternative when you cannot sync the files.
- **Missing or unreadable SecureString parameter.** The deployment trigger fails the stack deployment fast. The message names the configured parameter, `/opencode-lightsail/<InstanceName>/tailscale-auth-key` by default or your `tailscaleAuthKeyParameterName`. It fails on `ParameterNotFound`, access denied for `ssm:GetParameter`, KMS decrypt failures, missing or empty values, or a non-SecureString parameter. The default AWS-managed `aws/ssm` key is expected. A customer-managed KMS key is unsupported. It never logs key material. Create or update the parameter as a SecureString in the deployment region and redeploy. If you only changed the parameter value after an earlier deployment, the trigger will not re-run by itself. Refresh the bucket auth-key object manually or change a trigger input such as `tailscaleAuthKeyParameterName` before redeploying.
- **Missing auth key object at HTTP 404.** Setup fails with the exact object URI, upload command, and `sudo /opt/opencode/bin/tailscale-setup.sh apply` instructions. The trigger normally uploads the object from Parameter Store. Setup deletes it automatically after successful verified enrollment. A missing object during first boot means the trigger did not upload it or the object was deleted earlier. Provide a fresh key in the SecureString. Trigger a rerun or overwrite the object manually. Then rerun `apply`, or `apply --reauth` for a running node. An expired, consumed, or rejected key fails during `tailscale up` and leaves the bucket object in place. Store a fresh tagged preauthorized key, refresh the bucket object, and rerun `apply --reauth` when rotating an already enrolled node.
- **Bucket access denied.** The loader retries `AccessDenied` while reading the setup script. The downloaded script retries it while reading the auth key. Each retries 40 times at 15-second intervals, then prints the manual grant command:

  ```bash
  aws lightsail set-resource-access-for-bucket \
    --bucket-name <BucketName> \
    --resource-name <InstanceName> \
    --access allow \
    --region <region>
  ```

  Run that command promptly after any instance replacement or late bucket access. Rerun `apply` if bootstrap timed out. Check `fetch-secrets.sh`, `opencode-secrets.service`, and the bootstrap log as well. All three helpers retry while access propagates.
- **MagicDNS or HTTPS Certificates disabled, or certificate does not cover hostname.** The preflight fails before Serve or Funnel if `.CertDomains` does not cover `tailscaleHostname`. Enable MagicDNS and HTTPS Certificates in the admin console. Confirm `CertDomains` includes the hostname or a covering wildcard or domain. Then rerun `apply`.
- **Wrong MagicDNS name, suffix, or tag.** Verification prints observed versus expected DNS name, suffix, and tags. It refuses before Serve or Funnel. Delete or deauthorize the conflicting or old device in the admin console. Or create a new tagged key and run `sudo /opt/opencode/bin/tailscale-setup.sh apply --reauth`. Use `remove` and re-enroll if needed. This commonly happens after replacing an instance while the old node still holds the hostname. Setup fails closed instead of creating a suffixed duplicate or proceeding.
- **State mismatch or malformed state.** If `/opt/opencode/tailscale-serve.state` exists but is malformed, not root-owned, or does not match configured hostname, port, access, or target, `apply` refuses. It prints state and live status and leaves everything untouched. Inspect both before deliberate cleanup. `remove` also requires the recorded exact handler and visibility. It refuses on drift.
- **Port collision or handler drift.** Setup refuses without overwriting or resetting. Typical refusals are an unrelated web handler on the same `:port`, another service occupying the TCP port without HTTPS, an orphan HTTPS listener without our web handler, exact-handler or target drift, missing HTTPS flag, or a live public Funnel handler when Serve is desired. The refusal prints current state and live status. It suggests choosing `tailscaleHttpsPort=8443` or `10000`, or `remove`. Recover by manually removing an unrelated handler only if you own it. Or redeploy with `-c tailscaleHttpsPort=8443`, or `10000`. That updates the stack in place. Then sync the newly rendered loader, run `remove` for the old owned handler, and run `apply`. Or intentionally replace the instance after deleting the old Tailscale device. Never use `serve reset`, `funnel reset`, or `--reset`.
- **Lock contention.** `apply` or `remove` fails if another setup command holds `/run/opencode-tailscale.lock`, for example bootstrap's first-boot `apply`. Wait for bootstrap to reach completion or failure in `/var/log/opencode-bootstrap.log`, or for the other command to finish. Then retry. Do not kill `tailscaled` or delete the lock file while a command runs.
- **Tailscale version or package install failure.** Setup configures the official Tailscale Ubuntu apt repository and requires `>=1.52.0`. If apt or the version check fails, inspect `tailscale version`, apt output, and `journalctl -u tailscaled.service`. Restricted egress or blocked control or DERP connectivity can be checked with `tailscale netcheck`.

#### Auth-key rotation and Serve removal

Auth-key rotation does not change user data and does not replace the instance. The normal source of truth is the operator-managed Parameter Store SecureString. Changing only its value does not re-run the deployment trigger because the trigger fingerprint excludes secret values. See [Update an existing instance after a config change](#update-an-existing-instance-after-a-config-change). Create a new tagged preauthorized key and update the SecureString. Then either change a trigger input such as `tailscaleAuthKeyParameterName` and redeploy, or overwrite the bucket auth-key object manually for this rotation. Run `apply --reauth`. The setup script deletes the bucket auth-key object after verified reauthentication and Serve or Funnel success:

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

`apply --reauth` fetches the auth key object and runs `tailscale up --force-reauth`. Without `--reauth`, a running verified node skips the auth key object and does not delete a newly uploaded key. On successful reauthentication and verification, `tailscale-setup.sh` removes only the bucket auth-key object. On failure it leaves the object in place. It never touches Parameter Store, the setup script object, or tailnet devices. If the cleanup warning appears, delete the auth key object manually. Revoke the old key and delete or deauthorize the old device if you replace identity in the Tailscale admin console. The loader still fetches and SHA-256-verifies `tailscale/<InstanceName>/tailscale-setup.sh` from the bucket on every invocation, so keep that object in place. Deployment changes re-upload it automatically through the deployment trigger. The loader never deletes bucket objects. The setup script never deletes the setup script object.

Remove only the owned Serve or Funnel handler:

```bash
sudo /opt/opencode/bin/tailscale-setup.sh remove
```

`remove` verifies that the recorded state matches live owned handler and visibility. It runs only the mode-specific `tailscale serve --https=<port> off` or `tailscale funnel --https=<port> off`, confirms the handler is gone, and deletes only `/opt/opencode/tailscale-serve.state`. If no state file exists, it reports `no owned Tailscale Serve handler recorded` and exits 0. It does not touch unrelated ports or handlers, stop or disable `tailscaled`, uninstall Tailscale, log out the node, or delete bucket objects. Only `apply` removes the auth key object after verified enrollment. To decommission fully, run `remove` while the setup script object is readable. Delete the setup script and any remaining auth key object. Delete the Parameter Store parameter if it is no longer needed. Revoke keys. Optionally run `sudo tailscale logout`. Delete the device in the Tailscale admin console. Uninstall Tailscale manually only if desired.

#### Move an existing Caddy deployment to Tailscale

1. Run a final backup on the current instance: `sudo /opt/opencode/bin/backup-sync.sh`.
2. Create the tagged auth key SecureString at the resolved parameter path for the new `InstanceName`. The default path is `/opencode-lightsail/<InstanceName>/tailscale-auth-key`. Switch context to `exposure=tailscale`, `tailscaleHostname=<device>.<tailnet>.ts.net`, and `dnsMode=manual`. Drop Route 53 context `dnsMode=route53` and `hostedZoneId` because Tailscale rejects it. Remove the old Route 53 record separately if desired. The deployment trigger reads the SecureString and uploads the auth key object then the setup script during deployment.
3. Run `pnpm diff --profile <profile>`. Expect UserData and firewall changes from ports 22, 80, and 443 to port 22 only, and no Route 53 resource. These properties update in place, not as an instance replacement.
4. Deploy. CloudFormation updates the template in place and does not rerun bootstrap, so choose one path:
   - **Keep the existing instance.** Sync the newly rendered loader, user-data, and bootstrap files from the deployed stack template. See [Update an existing instance after a config change](#update-an-existing-instance-after-a-config-change). Install the Tailscale loader and run `apply` as above. Stop and disable Caddy. The instance name, static IP, root disk, and existing bucket access are preserved.
   - **Intentional replacement.** Snapshot and back up first. Replace the instance, for example by changing `instanceName` or `bundleId`, or by delete and recreate. Grant bucket access promptly with `aws lightsail set-resource-access-for-bucket` above. Wait for bootstrap to complete or fail in `/var/log/opencode-bootstrap.log`. The trigger uploads the auth key object then the setup script. The loader retries HTTP 404 for about five minutes if bootstrap races it. First boot runs `apply` automatically. If the auth key was stale or access was late, update or refresh the key and run `sudo /opt/opencode/bin/tailscale-setup.sh apply`.
5. Verify Tailscale access as above. If you replaced the instance, restore OpenCode database and config from bucket backups manually and workspace from git. The old root state is lost on replacement. Update or remove the old manual DNS `A` record as appropriate. Serve needs no public DNS. Funnel uses `*.ts.net` DNS. The old Caddy instance has no Tailscale node.

#### Roll back Tailscale to Caddy

1. On the Tailscale instance, run a final backup and then `sudo /opt/opencode/bin/tailscale-setup.sh remove` if reachable. If unreachable, inspect status and remove the owned handler deliberately. Never reset all handlers. Optionally run `sudo tailscale logout` and delete the old Tailscale device in the admin console so it cannot conflict with future names. Skip Tailscale CLI steps if the instance is already gone.
2. Deploy Caddy with `exposure=caddy` and Caddy-only context, for example:

   ```bash
   pnpm deploy --profile <profile> \
     -c exposure=caddy -c hostname=<your-domain>
   ```

   Add `-c dnsMode=route53 -c hostedZoneId=...` and optional `-c recordName=...` only if using Route 53. Add optional `-c tlsMode=auto|http`. Explicitly drop `-c tailscaleAccess=funnel` because funnel with `caddy` fails validation. Omit `-c tailscaleHostname` and `-c tailscaleHttpsPort`. Valid values are ignored under Caddy, but omit them for clarity. The stack update is in place. Ports 22, 80, and 443 reopen and new Caddy UserData renders. It is not an instance replacement. Cloud-init and bootstrap do not rerun. Either sync the newly rendered Caddy files and start Caddy and disable Tailscale on the existing instance, or intentionally replace the instance. Existing Tailscale state is not cleaned up automatically.
3. Grant bucket access promptly with `aws lightsail set-resource-access-for-bucket`, wait for bootstrap, and restore OpenCode database and config from bucket backups manually if needed. Update the manual DNS `A` record to the new `PublicIp`. Route 53 mode updates its record automatically.
4. Delete any `s3://<BucketName>/tailscale/<InstanceName>/auth-key` and `s3://<BucketName>/tailscale/<InstanceName>/tailscale-setup.sh` objects still present. Delete local key copies. Delete the Parameter Store SecureString if it is no longer needed. Revoke reusable keys. Delete the old Tailscale node if not already deleted. The retained bucket and backups remain.

### DNS and TLS modes (Caddy exposure only)

These settings apply only when `exposure=caddy`, the default. Under `exposure=tailscale`, CDK rejects `dnsMode=route53` and `tlsMode=http`. No Route 53 record, Caddy service, or Let's Encrypt certificate is created. Tailscale Serve and Funnel use Tailscale-issued certificates when MagicDNS and HTTPS Certificates are enabled. `hostname`, `dnsMode`, `recordName`, and `tlsMode=auto` remain validated but are unused by Tailscale outputs and assets.

In the default Caddy `tlsMode=auto`, Caddy uses the configured `hostname` as its site address. Caddy listens publicly on TCP 80 and 443, redirects HTTP to HTTPS, obtains and renews Let's Encrypt certificates with HTTP-01, and proxies WebSocket and SSE traffic to `127.0.0.1:49374`. OpenCode stays on loopback. Caddy adds no authentication layer.

The stack opens inbound TCP 22, 80, and 443 for IPv4 and IPv6 in Caddy mode. Tailscale mode opens only 22. Public HTTPS also requires a DNS record for `hostname` that points at the `PublicIp` output.

With `tlsMode=http`, Caddy uses a `:80` catch-all site and proxies to `127.0.0.1:49374`. It does not request certificates and does not use `hostname`. There is no TLS. Use this mode only for testing or trusted networks.

In `manual` DNS mode, create an `A` record at any DNS provider:

- Name: the configured `hostname`, for example `opencode.example.com`.
- Type: `A`.
- Value: the stack `PublicIp` output.
- TTL: the provider default or 300 seconds.

For Cloudflare, set the record to **DNS only**, the grey cloud. Do not proxy it with the orange cloud. Let's Encrypt HTTP-01 validation must reach Caddy on port 80. Caddy retries certificate issuance until DNS resolves to the static IP.

In `route53` mode, CDK creates one `A` record in the supplied hosted zone. The name is `recordName`, default `hostname`, and it points at the static IP. CDK manages only the record, not the hosted zone.

### Verify HTTPS and Caddy (Caddy exposure only)

These checks apply to `exposure=caddy`. For Tailscale, use [Verify Tailscale Serve or Funnel](#verify-tailscale-serve-or-funnel). After deployment and DNS propagation, check DNS, TLS, and Caddy:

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

An interactive SSH login prints the MOTD. With the default Caddy exposure, it shows the OpenCode URL, `OPENCODE_PASSWORD`, `opencode.service` and `caddy.service` status, workspace path, and pairing and TUI commands. With `exposure=tailscale`, it shows `opencode.service` and `tailscaled.service` status. Before Serve or Funnel is configured and verified, it prints `Tailscale Serve not configured` with recovery instructions instead of a dead URL. The instructions cover the auth-key upload fallback and `tailscale-setup.sh apply`. Fresh deployments are primed automatically by the deployment trigger. Once configured, the MOTD prints the exact Tailscale URL, including `:<tailscaleHttpsPort>` when the port is not 443. It also prints pairing and TUI commands. It prints a Funnel public warning only while a live Funnel handler is active. Non-interactive commands such as `scp` and `ssh host command` still run the MOTD script as root. PAM does not display its text.

### GitHub CLI, Docker, and Git identity

Bootstrap installs GitHub CLI, `gh`, and Docker Engine with the Compose plugin. Docker runs as a system service and `ubuntu` is in the `docker` group. Open a fresh SSH session after group changes before running `docker` commands. Authenticate GitHub CLI as `ubuntu` when needed:

```bash
gh auth login
gh auth setup-git
```

Bootstrap does not configure a Git commit identity. Set `ubuntu`'s name and email so commits match the linked GitHub account. Otherwise git derives an unattributed address such as `ubuntu@<hostname>`, which can block providers such as Vercel:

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

Open the URL printed by the stack, `OpenCodeUrl`, or by the MOTD. Sign in with `OPENCODE_PASSWORD` from `sudo cat /opt/opencode/secrets.env` on the instance. In Caddy mode the URL is `https://<Hostname>`, or `http://<PublicIp>` with `tlsMode=http`. In Tailscale mode use `https://<tailscaleHostname>`, with `:<tailscaleHttpsPort>` when the port is not 443. Do that only after Serve or Funnel is configured and verified. No pairing is required for password login.

### Create a pairing link

SSH to the instance as `ubuntu` and run `opencode pair` against the configured URL. For the default Caddy mode:

```bash
ssh -i ~/.ssh/LightsailDefaultKey-eu-west-2.pem ubuntu@<PublicIp>
opencode pair --url https://<Hostname>
```

For Tailscale mode, use the exact URL printed by the MOTD or `OpenCodeUrl`, for example `https://box.tail1234.ts.net` or `https://box.tail1234.ts.net:8443`. Use it after Serve or Funnel is configured. `opencode pair` uses the running managed service registration to mint a one-time link or QR code that points at that URL. Links are single-use and expire after a few minutes. Open the link or scan the QR code in the browser to receive a signed-in session. Paired sessions persist across reconnects until you change the server password. Changing the password revokes all paired sessions. In Caddy mode the URL is served by Caddy once DNS points at the static IP. In Tailscale mode it is served by Tailscale Serve or Funnel after `apply`.

### Connect from a local TUI

Connect a local TUI directly to the HTTPS endpoint with the server password. For the default Caddy mode:

```bash
OPENCODE_PASSWORD='<password>' opencode --server https://<Hostname>
```

For Tailscale mode, substitute the exact URL from the MOTD or `OpenCodeUrl`, for example `https://box.tail1234.ts.net` or `https://box.tail1234.ts.net:8443`. In Serve mode the device must be granted tailnet access. In Funnel mode the endpoint is publicly reachable. No pairing is needed for the TUI. Sessions, tools, and shell commands run on the instance. A local and remote version mismatch warns instead of disconnecting.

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

`/opt/opencode/secrets.env` is mode `0600` and contains `OPENCODE_PASSWORD`. `/opt/opencode/tailscale-serve.state` exists only in Tailscale mode. It is root-owned with mode `0600` and records the owned handler metadata. In Tailscale mode `/opt/opencode/bin/tailscale-setup.sh` with mode `0750` is a root-owned loader, not the full setup script. See [Prerequisites](#prerequisites) for loader behavior. The setup script object is rendered at synthesis and uploaded automatically by the Tailscale deployment trigger. It contains only public configuration, not secrets. The Tailscale auth key is operator-managed in a Parameter Store SecureString. The default path is `/opencode-lightsail/<InstanceName>/tailscale-auth-key`. `tailscaleAuthKeyParameterName` overrides it. The deployment trigger reads it with decryption and uploads the temporary bucket object at `s3://<BucketName>/tailscale/<InstanceName>/auth-key` before uploading the setup script. The secret value is never in `secrets.env`, user data, templates, outputs, MOTD, logs, or backups. Setup fetches the bucket object only when enrollment or `--reauth` is needed. It stages the file under `/run/opencode-tailscale.*` with mode `0600`, strips newlines into a `0600` file, and removes or shreds temporary files on exit. It deletes the bucket auth key object only after verified enrollment. It never touches Parameter Store. Never print, copy, or pass the key on a command line. Treat the key, `secrets.env`, and database and config backups as secrets:

```bash
sudo cat /opt/opencode/secrets.env
aws s3 ls s3://<BucketName>/ --region eu-west-2
aws s3api head-object --bucket <BucketName> --key tailscale/<InstanceName>/tailscale-setup.sh --region eu-west-2
aws s3api head-object --bucket <BucketName> --key tailscale/<InstanceName>/auth-key --region eu-west-2
aws s3 cp s3://<BucketName>/secrets.env - --region eu-west-2
```

Use `head-object` only for key metadata, existence, and the grant diagnostics in [Tailscale exposure](#tailscale-exposure). Do not download the auth key just to inspect it.

## Back up and restore

### Backup schedule and behavior

Two independent recovery layers exist:

1. A Lightsail AutoSnapshot of the whole instance daily at 03:00 UTC, with the Lightsail default seven-day snapshot window.
2. A nightly OpenCode state backup at 04:30 UTC, after the AutoSnapshot, run as root by `/etc/cron.d/opencode-backup`.

The backup script `/opt/opencode/bin/backup-sync.sh` does the following:

- Creates `/opt/opencode/backups/opencode-db-<UTC stamp>.db` with `sqlite3 <db> ".backup ..."` for an online, SQLite-consistent copy. It writes to a temporary file, enforces mode `0600`, and renames the file into place. Temporary files are removed on error. A missing OpenCode database fails with a non-zero exit and a clear log entry.
- Archives only non-secret config files from `/home/ubuntu/.config/opencode`: `opencode.json`, `opencode.jsonc`, and `config.json` when present. It writes `/opt/opencode/backups/opencode-config-<UTC stamp>.tar.gz`. It explicitly excludes `service.json` and `cli.json`. It skips the archive when no config files exist.
- Syncs `opencode-db-*.db` and `opencode-config-*.tar.gz` to `s3://<BucketName>/backups/` in `eu-west-2` with the instance bucket access. The local backup directory is root-owned and mode `0700`.
- Verifies each freshly uploaded database and config artifact with `aws s3api head-object`. It compares `ContentLength` to the local file size before pruning. A sync or verification failure exits non-zero and prunes nothing.
- After successful verification, prunes local artifacts and bucket objects older than `backupRetentionDays`. It uses `aws s3api list-objects-v2` and `jq`. It prunes only recognized backup artifact names. It never prunes the newest valid database and config set or `secrets.env`. It leaves unrelated objects untouched.
- Logs every action to `/var/log/opencode-backup.log` and exits non-zero on SQLite, archive, list, prune, or sync failures.

Run the job or a no-mutation dry run manually:

```bash
sudo /opt/opencode/bin/backup-sync.sh
sudo DRY_RUN=1 /opt/opencode/bin/backup-sync.sh
sudo DRY_RUN=1 RETENTION_DAYS=7 /opt/opencode/bin/backup-sync.sh
```

`DRY_RUN=1` creates no local artifacts or directories. It logs what it would create and sync, and calls `aws s3 sync --dryrun`. It deletes nothing locally or in the bucket. `RETENTION_DAYS` overrides the configured `backupRetentionDays` for one run. The configured value is written into the rendered script at first boot. Changing the context value requires replacing the instance or using the environment override for one run.

### Backup inventory and secret handling

- `s3://<BucketName>/secrets.env`: generated server password. It is retained across instance replacement and is not part of the database or config backups.
- `s3://<BucketName>/tailscale/<InstanceName>/tailscale-setup.sh`: deployment-uploaded rendered Tailscale setup script. It is non-secret public configuration. It is rendered at synthesis with the same CDK account, region, and context as the deploy. The Tailscale-only deployment trigger uploads it after the bucket exists. See [Prerequisites](#prerequisites) for trigger credentials, upload order, and failure behavior. The loader fetches and SHA-256-verifies it on every `apply`, `remove`, and `status` invocation. It retries a missing object for about five minutes while deployment uploads it. A stale object fails on hash mismatch. Keep it in place while the deployment is active or may be replaced. It is not included in backup artifacts. The trigger and setup script never delete it automatically. Trigger re-run conditions are in [Update an existing instance after a config change](#update-an-existing-instance-after-a-config-change).
- `s3://<BucketName>/tailscale/<InstanceName>/auth-key`: temporary Tailscale auth-key object. The deployment trigger uploads it from the operator-managed Parameter Store SecureString. The default path is `/opencode-lightsail/<InstanceName>/tailscale-auth-key`. Override the public name with `tailscaleAuthKeyParameterName`. It is sensitive, not embedded in user data, template, MOTD, or outputs, and not included in backup artifacts. `tailscale-setup.sh` deletes it after verified enrollment and Serve or Funnel configuration. It stays in place on failure. The trigger does not re-run when only the Parameter Store value changes. Refresh the bucket object manually or change a trigger input for rotation. Never touch or log Parameter Store values from the instance.
- `opencode-db-<UTC stamp>.db`: full OpenCode SQLite state. It contains sessions and provider credentials or OAuth tokens configured through OpenCode. Treat every database backup as a secret.
- `opencode-config-<UTC stamp>.tar.gz`: non-secret configuration files only. Secrets such as `service.json` and `cli.json` are excluded.
- The Lightsail bucket is private, lives in the `OpenCodeLightsail` stack, and is retained across stack deletion. Bucket access is declared with `ResourcesReceivingAccess`. An imported bucket may need a follow-up deploy and drift check. A replacement instance may need the optional manual grant. Anyone with bucket or instance access can read the password, database, provider credentials, any Tailscale auth-key object left in the bucket, and the non-secret Tailscale setup script object.
- The workspace is not backed up. Its canonical backup is upstream git.

### Restore a whole instance from a Lightsail snapshot

Use this procedure after disk corruption or a failed instance. Data written after the snapshot time is lost.

1. In the Lightsail console, choose Snapshots, select an automatic snapshot of the instance, and create a new instance from it in `eu-west-2`.
2. Detach the static IP from the old instance if it is still attached. Attach `<InstanceName>-ip`, the stack static IP, to the new instance. The public address and DNS record stay unchanged.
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

The snapshot contains local backups, secrets, config, and the workspace as of the snapshot time. In Tailscale mode it also contains `/var/lib/tailscale/tailscaled.state` and `/opt/opencode/tailscale-serve.state`. These copy the node identity and Serve ownership state. The loader still fetches the setup script itself from the bucket. Never run the old and restored instances concurrently. The restored device can conflict with or duplicate the old device's MagicDNS name. Setup verifies the exact name, tags, and suffix and refuses on mismatch. Delete or deauthorize the old device in the Tailscale admin console. Or on the restored instance run `sudo tailscale logout` and delete the old device. Ensure the matching auth key and setup script objects are at `s3://<BucketName>/tailscale/<InstanceName>/auth-key` and `s3://<BucketName>/tailscale/<InstanceName>/tailscale-setup.sh`. The deployment trigger uploads them from Parameter Store on deploy. Redeploy if config or assets changed. Remember that a value-only Parameter Store change does not re-run the trigger. Then run `sudo /opt/opencode/bin/tailscale-setup.sh apply --reauth`, or `apply` if the node needs login. Verify identity and Serve. Never use `serve reset`, `funnel reset`, or `--reset`.

### Restore state from bucket backups

Use this procedure to restore OpenCode sessions and configuration into a fresh instance while reusing the retained bucket secrets. The bucket keeps `secrets.env`, so the fresh instance boots with the same password. On a fresh deploy, declarative `ResourcesReceivingAccess` grants the new instance bucket access automatically. A replacement instance may need the manual grant from [Resize or replace the instance (optional)](#resize-or-replace-the-instance-optional). Bootstrap recreates the managed service configuration.

1. Deploy or redeploy `OpenCodeLightsail` with the same bucket configuration. Wait for bootstrap to finish. If the bucket already exists from a retained or prior deployment, import it into the stack first. See [Bucket access and existing buckets](#bucket-access-and-existing-buckets). Check access after the deploy and drift check. Verify OpenCode is healthy. For `exposure=tailscale`, create or update the tagged auth key SecureString. The default path is `/opencode-lightsail/<InstanceName>/tailscale-auth-key`. Let the deployment trigger upload the auth key object then the setup script matching this deployment's exact context at `tailscale/<InstanceName>/auth-key` and `tailscale/<InstanceName>/tailscale-setup.sh`. First-boot `apply` runs automatically after bootstrap health and cron. Wait for deployment and bootstrap completion or failure in `/var/log/opencode-bootstrap.log`. Do not race it merely because SSH is available. Refresh the key or objects if the SecureString was missing or stale. A value-only Parameter Store change does not re-run the trigger. Delete the old Tailscale device first if restoring onto a replacement to avoid duplicate identity. See [Tailscale exposure](#tailscale-exposure).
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

4. If a config archive is present, inspect it and extract only allowlisted non-secret config files: `opencode.json`, `opencode.jsonc`, and `config.json`. Leave `service.json` and `cli.json` untouched. If no config archive exists for the stamp, skip this step:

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

Then run the authenticated health check from [Check server health](#check-server-health). Changing `opencodeVersion` in CDK context updates the instance's UserData in place without replacing the instance or rerunning bootstrap. The new version is only installed automatically on a fresh or intentionally replaced instance. Use this update script or the manual steps for an existing instance. `update.sh` is installed in both Caddy and Tailscale exposure modes. It does not manage Tailscale Serve, auth keys, or tailnet devices.

### Change the server password

Rotating the password revokes every paired session because session tokens are signed with a key derived from the server password. Change it deliberately.

Stop the unit first. Update OpenCode's managed service config. Update the local and bucket secrets so bootstrap and health checks stay in sync. Then start the unit and run the health check with the new password. Run the `opencode service set password` command as `ubuntu`.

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

`remove` deletes only the owned Serve or Funnel handler and state file. Never use `serve reset`, `funnel reset`, or `--reset`. Delete the old Tailscale device and revoke reusable keys in the Tailscale admin console. Delete local auth-key copies. Destroying the stack does not delete the tailnet node, revoke keys, or delete the bucket key or setup script objects.

Destroy the stack:

```bash
pnpm destroy --profile <your-profile>
```

`pnpm destroy` destroys the single `OpenCodeLightsail` stack. It removes the instance, static IP, Route 53 DNS record when present in Caddy mode only, and AutoSnapshots. The private bucket is retained. It stays behind with `secrets.env`, database backups, config archives, and any Tailscale auth-key and setup-script objects left in it. Tailnet devices and Tailscale auth keys are outside the stack and are not cleaned up automatically. The stack has no termination protection.

To redeploy with the same durable state:

1. Import the retained bucket into the new stack before deploying. See [Bucket access and existing buckets](#bucket-access-and-existing-buckets):

   ```bash
   pnpm cdk deploy --import-existing-resources --profile <your-profile>
   ```

2. Follow with a deploy using the same bucket configuration and context values such as `-c hostname=...`. Then check drift:

   ```bash
   pnpm deploy --profile <your-profile>
   pnpm diff --profile <your-profile>
   ```

   Import does not validate property values. Check drift and bucket access after deploy. For Tailscale redeploy, include `-c exposure=tailscale -c tailscaleHostname=<device>.<tailnet>.ts.net -c dnsMode=manual` and optional `tailscaleAccess`, `tailscaleHttpsPort`, or `tailscaleAuthKeyParameterName`. Create the tagged auth key SecureString at the resolved parameter path, default `/opencode-lightsail/<InstanceName>/tailscale-auth-key`. The deployment trigger reads it and uploads the auth key object then the setup script rendered with the exact redeploy context at `tailscale/<InstanceName>/auth-key` and `tailscale/<InstanceName>/tailscale-setup.sh`. Wait for deployment and bootstrap completion or failure in `/var/log/opencode-bootstrap.log`. First boot runs `apply` automatically. Delete any old Tailscale device in the admin console before redeploying to avoid duplicate MagicDNS names.
3. Confirm the new instance has bucket access. If access is missing after the import or an instance replacement, run the manual grant from [Resize or replace the instance (optional)](#resize-or-replace-the-instance-optional) while bootstrap retries. The Tailscale loader and downloaded script also retry `AccessDenied` for 40×15s each and print the grant command on timeout. The loader retries a missing setup script for 20×15s while the deployment trigger uploads it.
4. Bootstrap fetches the existing `secrets.env` and reuses the same `OPENCODE_PASSWORD`.
5. The new stack gets a new `PublicIp`. In Caddy manual DNS mode, update the `A` record to the new `PublicIp`. Caddy Route 53 mode updates the record automatically. Tailscale Serve and Funnel need no public DNS record. Funnel uses `*.ts.net` DNS.
6. If you need OpenCode sessions or config, restore manually from the bucket backups using [Restore state from bucket backups](#restore-state-from-bucket-backups).

Redeploying without importing the retained bucket first attempts to create a bucket with the same default name in the new stack and fails.

Only if you intend to decommission the retained bucket after the stack is destroyed, purge its objects and delete it manually:

```bash
aws s3 rm s3://<BucketName> --recursive --region eu-west-2
aws lightsail delete-bucket --bucket-name <BucketName> --force-delete --region eu-west-2
```

Deleting the bucket permanently loses `secrets.env`, all backups, and any remaining Tailscale auth-key and setup-script objects. A later fresh deploy with a newly created bucket generates a fresh password. For Tailscale exposure, create the Parameter Store SecureString before deploying. The deployment trigger uploads the auth key object then the setup script so first boot can run `apply` unattended.

## Cost levers

- **Instance bundle.** The default `bundleId` is `medium_3_0`. A smaller Lightsail bundle lowers the monthly price if builds fit. A larger bundle adds memory and CPU. Changing `bundleId` or `blueprintId` replaces the instance.
- **Bucket size and retention.** The `OpenCodeLightsail` private bucket uses Lightsail `small_1_0`. Keep `backupRetentionDays` modest, with a default of 30. This caps the number and size of database and config artifacts retained locally and in the bucket. Workspace git repositories are not backed up here. Their canonical backup is upstream git.
- **DNS mode.** `manual` creates no DNS resources in the stack. `route53` creates one A record in an existing hosted zone. It is available only with `exposure=caddy` and is rejected under Tailscale. Standard Route 53 query and hosted zone charges apply if you do not already pay for that zone.
- **Tailscale exposure.** Tailscale mode still uses the same Lightsail instance, static IP, private bucket, and AutoSnapshots. It opens only TCP 22 and creates no Route 53 record. It avoids Caddy's public 80 and 443 inbound ports. Tailscale account and plan costs and Funnel availability are outside the stack.
- **Snapshots and static IP.** Automatic daily snapshots use the Lightsail default seven-day window and are deleted with the instance. They are not durable across stack deletion. Extra manual snapshots or additional instances add cost. The static IP has no extra charge while it is attached to a running instance. Destroying the stack releases it. Redeploy creates a new one.
