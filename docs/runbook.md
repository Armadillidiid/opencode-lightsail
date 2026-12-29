# Runbook

Use this runbook to deploy, inspect, back up, restore, update, replace, and destroy a OpenCodeBazook deployment. Run commands on the instance through SSH or SSM Session Manager unless a step says otherwise. Replace placeholders such as `<PublicIp>`, `<InstanceName>`, `<BucketName>`, `<region>`, and `<profile>` with your actual values. The default region is `eu-west-2`.

## Repository and command layout

The repository root is a pnpm workspace orchestrator (`opencode-bazook`). Workspace-wide commands run from the root: `pnpm install`, `pnpm lint`, `pnpm lint:fix`, `pnpm format`, `pnpm format:check`, `pnpm typecheck`, and `pnpm test`. The CDK app lives in `packages/infra` (`@opencode-bazook/infra`), `apps/web` (`@opencode-bazook/web`) is a private package, `apps/server` (`@opencode-bazook/server`) is the Local connector CLI published with bin `opencode-bazook-connector`, `packages/contracts` (`@opencode-bazook/contracts`) holds private shared Effect Schema and HttpApi contracts, and `packages/client-runtime` (`@opencode-bazook/client-runtime`) holds the private browser-safe Effect Local connector runtime. Dependency direction: `packages/contracts` ← `packages/client-runtime` ← `apps/web`, and `packages/contracts` → `apps/server` (bundled into the published artifact). `apps/web` never imports `apps/server`, and `apps/server` never imports `apps/web` or `packages/client-runtime`; `packages/contracts/test/import-boundaries.test.ts` enforces the workspace boundaries.

Run CDK commands through the package filter: `pnpm --filter @opencode-bazook/infra run <script>` for `cdk`, `synth`, `diff`, `deploy`, `destroy`, `render:tailscale-setup`, and `typecheck`. CDK files such as `packages/infra/cdk.context.json` and `packages/infra/cdk.out` live under `packages/infra/`.

## Local connector CLI

Run the Local connector on the operator's computer with `opencode-bazook-connector [--port <n>] [--yes] [--open] [--help] [--version]`, or from the workspace with `pnpm --filter @opencode-bazook/server run dev`. It binds only to loopback `127.0.0.1`, warns about browser access to local operations, and requires confirmation unless you pass `--yes`. `--port <n>` and `--port=<n>` select the loopback port as an integer from `1` to `65535`; precedence is the CLI flag, then `PORT`, then `48456`. The listener binds before startup prints the handoff URL `<web-origin>/connect#token=<token>&port=<port>` using the selected port and the manual token to stdout; `--open` opens the bare hosted frontend origin without the token. Bind failures report the error to stderr and exit non-zero without printing a handoff or opening the browser. `--help` prints usage and `--version` prints the package version; both exit 0 before config validation or consent. Unknown arguments and invalid or missing `--port` values print usage to stderr and exit with status 2. From the repository root, `pnpm test:bin:artifact` builds, packs, and scans the artifact without network access; `pnpm test:bin` also installs the tarball and exercises the published bin.

| Variable                | Default                                                   | Purpose                                                                                                                                                                                                             |
| ----------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CONNECTOR_WEB_ORIGIN`  | `http://localhost:3000`                                   | Hosted frontend origin used for the handoff URL, Origin allowlist, and CORS. Must be an exact absolute `http(s)` origin with no path, query, fragment, credentials, or wildcard.                                    |
| `CONNECTOR_DEV_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` when unset* | Comma-separated exact local development origins allowed in addition to `CONNECTOR_WEB_ORIGIN`. Set an empty value to disable dev origins; blank entries and wildcards are rejected. Same setting feeds the web CSP. |
| `PORT`                  | `48456`                                                   | Loopback connector port, an integer from `1` to `65535`.                                                                                                                                                            |
| `--port <n>`            | none (uses `PORT`, then `48456`)                          | CLI loopback connector port, an integer from `1` to `65535`. Accepts `--port <n>` or `--port=<n>` and takes precedence over `PORT`.                                                                                 |

\* The default dev origins apply only when `CONNECTOR_WEB_ORIGIN` is unset (local development). When `CONNECTOR_WEB_ORIGIN` is configured, only that hosted origin is allowlisted unless `CONNECTOR_DEV_ORIGINS` explicitly adds dev origins. The web app reads `CONNECTOR_DEV_ORIGINS` for its CSP `connect-src` dev origins as well. These are exact configurable origins, not arbitrary localhost ports. Invalid `CONNECTOR_WEB_ORIGIN`, `CONNECTOR_DEV_ORIGINS`, or `PORT` values fail startup with a `ConfigError` instead of falling back.

### Connect gate and token handoff

The hosted app renders the Connect gate at `/` when no Connector session exists and the authenticated app shell when connected. The gate shows connector status, retry attempts, a setup command with a package-manager selector and copy action, manual token and port override inputs, `/health` detection, and browser help. Package-manager commands for `@opencode-bazook/server` are:

| Manager | Command                            |
| ------- | ---------------------------------- |
| npm     | `npx @opencode-bazook/server`      |
| pnpm    | `pnpm dlx @opencode-bazook/server` |
| yarn    | `yarn dlx @opencode-bazook/server` |
| bun     | `bunx @opencode-bazook/server`     |
| nub     | `nubx @opencode-bazook/server`     |
| vp      | `vp dlx @opencode-bazook/server`   |

A non-default port appends `--port <port>` to the shown command. The `/connect#token=<token>&port=<port>` route consumes, validates, and strips the fragment, then replaces the route with `/`. Future authenticated routes use the `RequireConnectorSession` guard and redirect to `/` without a Connector session.

Manual token entry validates through the protected connector `describe` endpoint and saves credentials only after success, in memory plus per-tab `sessionStorage`; no `localStorage` or cookies are used, and the raw token is not logged or kept in state. When no usable session is known, including disconnected and rejected-token (401/403) states, the app polls unauthenticated `GET /health` about every two seconds to distinguish connector detected from not running; a token is still required. Stored or manual credentials in retryable states (unreachable, connection lost, protocol error) auto-retry about every two seconds with an attempt count and a Retry now action, stopping on connected, invalid token, forbidden, or disconnected. A single controller mounted at the app root owns initialization, retry attempts, and retry/health scheduling so navigation and multiple consumers cannot duplicate or reset retries; each poll waits for the previous request, and in-flight probes abort on port, state, or mount changes. Losing the connector while in the app returns to the Connect gate. The app shell shows connector session details, Check connection, Disconnect, and a placeholder Tasks view.

## Before you deploy

- Use Node.js 24 and pnpm 11.
- Install AWS CLI v2 with credentials/profile access to the target account.
- Set `CDK_DEFAULT_ACCOUNT` to the target account ID. `CDK_DEFAULT_REGION` is optional and defaults to `eu-west-2`.
- Bootstrap CDK in that account and region: `pnpm --filter @opencode-bazook/infra run cdk bootstrap aws://$CDK_DEFAULT_ACCOUNT/${CDK_DEFAULT_REGION:-eu-west-2}`.
- Have an existing VPC and public subnet that satisfy [existing network requirements](#existing-network-requirements). The stack creates no VPC resources.
- Synthesize/deploy with credentials that can run the EC2 network resolver describes and read the Canonical Ubuntu AMI SSM parameter when it is not cached. The resolver runs in the synthesis process.
- For the default `exposure=caddy` mode, prepare a DNS zone for `hostname`. Use any provider in manual mode or a Route 53 hosted zone ID for `dnsMode=route53`.
- For `exposure=tailscale`, prepare the tailnet, enable MagicDNS and HTTPS Certificates, define `tag:opencode-bazook`, grant tailnet access to the chosen HTTPS port, and decide whether Funnel is allowed. Create a tagged auth key and store it in an operator-managed Parameter Store SecureString before deployment. See [Tailscale exposure](#tailscale-exposure).
- A fresh deployment creates the private retained S3 backup bucket in the `OpenCodeBazook` stack. If an S3 bucket with the configured name already exists from an earlier deployment, import it into `OpenCodeBazook` first. See [Existing backup bucket and import](#existing-backup-bucket-and-import).
- The stack creates an ED25519 SSH key pair named `<InstanceName>-key`. Its private key is generated by EC2 and stored in the SSM SecureString parameter `/ec2/keypair/<key-pair-id>`; no pre-existing SSH key is needed. Retrieve it after deployment with [SSH access](#ssh-access).
- For SSM Session Manager access, install the AWS Session Manager plugin locally if you want interactive sessions. The instance role includes `AmazonSSMManagedInstanceCore`, and the user-data stub ensures the SSM agent is enabled early.

### Existing network requirements

The stack resolves one existing public IPv4 subnet at synthesis time via the AWS SDK EC2 client. It creates no VPC, subnet, internet gateway, NAT gateway, or IPv6 resources.

Selection order:

1. Explicit `subnetId` context, if set.
2. The region's default VPC, if one exists.
3. The region's only VPC, if exactly one VPC exists.
4. Otherwise synthesis fails: zero VPCs, multiple VPCs with no default and no `subnetId`, or no usable subnet in the VPC.

A selected subnet must satisfy all of these checks, or synthesis fails with a specific error:

- The subnet exists and is in the resolved VPC. `subnetId` must match `^subnet-[0-9a-f]{8,17}$`.
- The subnet state is `available` when reported, and it has an Availability Zone.
- Its effective route table has an active IPv4 default route `0.0.0.0/0` targeting an internet gateway (`igw-...`). NAT-gateway-only, transit-gateway, instance-routed, inactive, and missing default routes are rejected. The subnet must be public; private/NAT-only subnets fail.
- The subnet's Availability Zone offers the configured `instanceType` (default `t3.medium`) according to `DescribeInstanceTypeOfferings`.
- VPC Block Public Access does not block the subnet. If the VPC Block Public Access mode is not `off`, there must be an active `allow-bidirectional` exclusion targeting the subnet or its VPC. Otherwise synthesis fails with the block mode and remediation.

Useful inspection commands:

```bash
aws ec2 describe-vpcs --region <region> \
  --query 'Vpcs[].[VpcId,IsDefault,CidrBlock]' --output table
aws ec2 describe-subnets --filters Name=vpc-id,Values=<VpcId> --region <region> \
  --query 'Subnets[].[SubnetId,AvailabilityZone,MapPublicIpOnLaunch,State]' --output table
aws ec2 describe-route-tables --filters Name=vpc-id,Values=<VpcId> --region <region> \
  --query 'RouteTables[].[RouteTableId,Associations[].SubnetId,Routes[].{Dest:DestinationCidrBlock,Gateway:GatewayId,State:State}]' --output table
aws ec2 describe-instance-type-offerings --location-type availability-zone \
  --filters Name=location,Values=<AvailabilityZone> Name=instance-type,Values=<InstanceType> \
  --region <region> --query 'InstanceTypeOfferings[].[Location,InstanceType]' --output table
```

The resolver does not create or repair networking. Fix the subnet, route, availability zone, or Block Public Access state in the account, or supply a different `-c subnetId=...`. IPv6 is not used anywhere in the stack.

## Configure and deploy

### Configuration reference

Every setting has a default. Override any key with `-c key=value`. Only the keys below are read; unknown context keys are ignored. Removed legacy keys such as `bundleId`, `blueprintId`, and `availabilityZone` are not read.

| Key                             | Default                                              | Purpose                                                                                                                                                                                                                           |
| ------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hostname`                      | `opencode.example.com`                               | Public FQDN without a scheme for Caddy mode. Validated and ignored for Tailscale.                                                                                                                                                 |
| `instanceName`                  | `opencode-bazook`                                    | EC2 resource name prefix; derives key pair name `<instanceName>-key`, secrets parameter `/opencode-bazook/<instanceName>/secrets.env`, and default Tailscale auth parameter `/opencode-bazook/<instanceName>/tailscale-auth-key`. |
| `instanceType`                  | `t3.medium`                                          | EC2 instance type. Must be offered in the resolved subnet's Availability Zone.                                                                                                                                                    |
| `subnetId`                      | none                                                 | Optional existing public subnet ID. Overrides default/only-VPC discovery.                                                                                                                                                         |
| `opencodeVersion`               | `2.6.4`                                              | Pinned OpenCode version installed at first boot.                                                                                                                                                                                  |
| `dnsMode`                       | `manual`                                             | `manual` creates no DNS resources. `route53` creates an A record in Caddy mode only.                                                                                                                                              |
| `tlsMode`                       | `auto`                                               | `auto` enables Caddy automatic HTTPS for `hostname`. `http` serves plain HTTP on port 80. Caddy only; rejected with Tailscale.                                                                                                    |
| `hostedZoneId`                  | none                                                 | Required when `dnsMode=route53` in Caddy mode only. Existing Route 53 hosted zone ID.                                                                                                                                             |
| `recordName`                    | `<hostname>`                                         | Optional Route 53 record FQDN. Used only when `dnsMode=route53` and `exposure=caddy`.                                                                                                                                             |
| `bucketName`                    | `opencode-bazook-<account>`                          | Private retained S3 backup bucket in `OpenCodeBazook`. Independent of `instanceName`.                                                                                                                                             |
| `backupRetentionDays`           | `30`                                                 | Days to keep local/S3 backups and DLM EBS snapshots. Integer 1 to 3650.                                                                                                                                                           |
| `exposure`                      | `caddy`                                              | `caddy` uses public Caddy by default. `tailscale` uses Tailscale Serve or Funnel.                                                                                                                                                 |
| `tailscaleHostname`             | none                                                 | Required when `exposure=tailscale`. MagicDNS FQDN `<device>.<tailnet>.ts.net`.                                                                                                                                                    |
| `tailscaleAccess`               | `serve`                                              | `serve` uses tailnet HTTPS. `funnel` uses public HTTPS. `funnel` is rejected when `exposure=caddy`.                                                                                                                               |
| `tailscaleHttpsPort`            | `443`                                                | `443`, `8443`, or `10000` for Tailscale Serve or Funnel. Ignored for `caddy`.                                                                                                                                                     |
| `tailscaleAuthKeyParameterName` | `/opencode-bazook/<InstanceName>/tailscale-auth-key` | Optional Parameter Store parameter name/path override for the Tailscale auth key SecureString. Public name only, never the secret value. Ignored for `caddy`.                                                                     |

`instanceType` defaults to `t3.medium`. The type pattern accepts values like `t3.medium` or `m7g.large`, and the resolved Availability Zone must offer it.

Additional validation rules:

- `tailscaleHostname` is required when `exposure=tailscale`. It must be lowercase `<single-device-label>.<single-tailnet-label>.ts.net`, matching the tailnet MagicDNS suffix, without scheme or trailing dot. It is validated but ignored when `exposure=caddy`.
- `exposure=tailscale` requires `dnsMode=manual` (the default) and rejects `tlsMode=http`. `tlsMode=auto` is accepted but unused because Caddy is not installed. `exposure=caddy` rejects `tailscaleAccess=funnel`; other valid Tailscale fields are accepted and ignored. Malformed Tailscale values are rejected in every mode.
- `tailscaleAccess` is `serve` or `funnel`. `tailscaleHttpsPort` accepts only `443`, `8443`, or `10000`, as an integer or all-digit string.
- `tailscaleAuthKeyParameterName` must be a valid Parameter Store name/path of letters, digits, `.`, `_`, `-`, and `/`, at most 1011 characters, with no empty, `.`, or `..` segments. Invalid overrides fail validation.
- Never put a Tailscale auth key or any secret value in CDK context. Only the keys listed above are read. The Tailscale auth key SecureString and Secrets parameter are read by the instance at runtime using the instance role; the stack template, user data, and bootstrap asset contain no secret values.
- The default bucket name is deterministic at `opencode-bazook-<account>` and does not change when `instanceName` changes. `bucketName` is validated when derived.

The deploy prints five outputs in every mode: `PublicIp`, `BucketName`, `Hostname`, `InstanceName`, and `OpenCodeUrl`.

- In default Caddy mode, `Hostname` is `hostname` and `OpenCodeUrl` is `https://<hostname>`. Caddy serves that URL once DNS points the hostname at `PublicIp` (the Elastic IP). With `-c tlsMode=http`, Caddy serves plain HTTP on port 80 and the stack outputs `OpenCodeUrl = http://<PublicIp>`.
- In Tailscale mode, `Hostname` is `tailscaleHostname` and `OpenCodeUrl` is `https://<tailscaleHostname>`. When the port is not 443, it is `https://<tailscaleHostname>:<tailscaleHttpsPort>`. These outputs describe the intended endpoint and become live after first-boot `tailscale-setup.sh apply` succeeds on the instance.
- `PublicIp` is the associated Elastic IP and remains the SSH and manual-DNS target in both modes.

### Deploy examples

The CDK CLI populates `CDK_DEFAULT_ACCOUNT` and `CDK_DEFAULT_REGION` from the active profile, or use shell environment variables. Synthesis requires live AWS credentials because the existing-network resolver runs at synth time.

Run checks and deploy with defaults:

```bash
pnpm install
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm --filter @opencode-bazook/infra run synth --profile <profile>
pnpm --filter @opencode-bazook/infra run diff --profile <profile>
pnpm --filter @opencode-bazook/infra run deploy --profile <profile>
```

`pnpm --filter @opencode-bazook/infra run synth` and `pnpm --filter @opencode-bazook/infra run diff` also perform the network resolver lookup and may fetch the Canonical AMI context value on first use. Deploy automatically synthesizes with the same config.

Deploy with a hostname override, explicit subnet/type, and optional instance name:

```bash
pnpm --filter @opencode-bazook/infra run deploy --profile <profile> \
  -c hostname=<your-domain> \
  -c subnetId=subnet-0123456789abcdef0 \
  -c instanceType=t3.medium \
  -c instanceName=opencode-bazook
```

Deploy without a domain over plain HTTP for temporary testing or trusted networks:

```bash
pnpm --filter @opencode-bazook/infra run deploy --profile <profile> -c tlsMode=http
```

Deploy with Route 53 managing the A record in an existing hosted zone:

```bash
pnpm --filter @opencode-bazook/infra run deploy --profile <profile> \
  -c dnsMode=route53 -c hostedZoneId=Z1234567890ABC
```

Override the Route 53 record name with a bare FQDN:

```bash
pnpm --filter @opencode-bazook/infra run deploy --profile <profile> \
  -c dnsMode=route53 -c hostedZoneId=Z1234567890ABC \
  -c hostname=opencode.example.com -c recordName=opencode.example.com
```

`hostedZoneId` is required when `dnsMode=route53`. In `manual` mode no DNS resources are created and supplied DNS settings are validated but not used for stack resources. In `route53` mode the A record targets the Elastic IP. IPv4 only; there is no AAAA record.

Deploy Tailscale Serve or Funnel as shown in [Tailscale exposure](#tailscale-exposure). The deploy returns when the EC2 instance is running; bootstrap continues asynchronously. Do not assume bootstrap is complete merely because the stack finished; wait for SSM/log checks or bootstrap completion.

### AMI context cache refresh

The stack uses `MachineImage.fromSsmParameter` for the Canonical Ubuntu 24.04 amd64 parameter with `cachedInContext: true`. The first synthesis without a cached value queries SSM and writes a context entry to `packages/infra/cdk.context.json` under a key like:

```text
ssm:account=<account>:parameterName=/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id:region=<region>
```

Until that entry exists, synthesis needs `ssm:GetParameter` permission on the public Canonical parameter. The resolved AMI ID is embedded in the template; the stack creates no SSM parameter resource.

To pick up a newer Canonical AMI:

1. Snapshot and run a final S3 backup first. An AMI change replaces the EC2 instance and loses the root disk, Workspace, local backups, and Tailscale node state.
2. Delete the `ssm:...parameterName=/aws/service/canonical/...` entry from `packages/infra/cdk.context.json` (or remove `packages/infra/cdk.context.json`), run `pnpm --filter @opencode-bazook/infra run synth --profile <profile>` or `pnpm --filter @opencode-bazook/infra run diff --profile <profile>` with SSM permissions to refresh it, then deploy.
3. Confirm `ImageId` changed before applying. Clean up the old Tailscale device and refresh a consumed single-use Tailscale auth key as needed in [Update, replace, and reinstall](#update-replace-and-reinstall).

### Existing backup bucket and import

A fresh `pnpm --filter @opencode-bazook/infra run deploy` creates the private retained S3 bucket in the single `OpenCodeBazook` stack with the configured `bucketName` (default `opencode-bazook-<account>`). The bucket uses Block Public Access all on, SSE-S3, versioning off, enforced SSL, and retain policies. The instance role is granted scoped access to `backups/*` by the stack's inline IAM policy; there is no bucket access propagation retry or manual grant step.

If an S3 bucket with that name already exists from an earlier deployment or another owner and you want to keep its backups, import it into the new stack before deploying:

```bash
pnpm --filter @opencode-bazook/infra run cdk deploy --import-existing-resources --profile <profile>
```

Use `pnpm --filter @opencode-bazook/infra run cdk import --profile <profile>` instead only when the `OpenCodeBazook` stack already exists and you are adopting the bucket into it. The bucket name must match `bucketName`. Import does not validate property values; follow with a deploy and drift check:

```bash
pnpm --filter @opencode-bazook/infra run deploy --profile <profile>
pnpm --filter @opencode-bazook/infra run diff --profile <profile>
aws s3api get-bucket-versioning --bucket <BucketName> --region <region>
aws s3api get-bucket-encryption --bucket <BucketName> --region <region>
aws s3api get-public-access-block --bucket <BucketName> --region <region>
```

Because the instance role's permissions come from the stack role policy, the instance does not need manual bucket authorization after replacement. Bootstrap secrets come from Parameter Store, not the bucket, so first boot does not wait on bucket reachability.

## Access and secrets

### SSH access

Retrieve the stack-created key pair's private key from the SSM SecureString parameter `/ec2/keypair/<key-pair-id>`:

```bash
KEY_ID=$(aws ec2 describe-key-pairs \
  --key-names <InstanceName>-key --region <region> \
  --query 'KeyPairs[0].KeyPairId' --output text)
aws ssm get-parameter \
  --name "/ec2/keypair/$KEY_ID" --with-decryption --region <region> \
  --query Parameter.Value --output text > <InstanceName>-key.pem
chmod 400 <InstanceName>-key.pem

ssh -i <InstanceName>-key.pem ubuntu@<PublicIp>
```

The key pair is ED25519/PEM. The private key is not in the CloudFormation template, user data, bucket, or outputs. Save the key before destroying the stack; the key pair is a stack resource. TCP 22 is open to IPv4 in both exposure modes.

### SSM Session Manager access

The instance role includes `AmazonSSMManagedInstanceCore`, and the user-data stub installs/enables `amazon-ssm-agent.service` before downloading the bootstrap asset. Use SSM Session Manager when SSH is unavailable or as a recovery path; no inbound port or bastion is required beyond the agent's outbound connection.

```bash
INSTANCE_ID=$(aws ec2 describe-instances --region <region> \
  --filters "Name=tag:Name,Values=<InstanceName>" "Name=instance-state-name,Values=running" \
  --query 'Reservations[0].Instances[0].InstanceId' --output text)
aws ssm start-session --target "$INSTANCE_ID" --region <region>
```

Install the AWS Session Manager plugin locally for interactive sessions. Verify registration with `aws ssm describe-instance-information --region <region> --filters Key=InstanceIds,Values=$INSTANCE_ID`. If the SSM agent is not yet registered, wait for user data; check `/var/log/opencode-user-data.log` through console/SSH if available. Session Manager is useful when bootstrap fails because the stub starts the agent first.

### Read and update secrets

Secrets are stored only in the SSM SecureString parameter `/opencode-bazook/<InstanceName>/secrets.env` (unless you changed `instanceName`). Read it with decryption:

```bash
aws ssm get-parameter --name /opencode-bazook/<InstanceName>/secrets.env \
  --with-decryption --region <region> --query Parameter.Value --output text
```

On the instance, `opencode-secrets.service` fetches it into root-owned `/opt/opencode/secrets.env` mode `0600`. View locally with `sudo cat /opt/opencode/secrets.env` or `sudo systemctl status opencode-secrets.service --no-pager`. Do not commit, paste, or log secret values.

To add or change provider keys (for example an API key used by OpenCode), update the parameter rather than editing only the local file:

```bash
umask 077
aws ssm get-parameter --name /opencode-bazook/<InstanceName>/secrets.env \
  --with-decryption --region <region> --query Parameter.Value --output text > secrets.env
# Edit secrets.env: preserve the OPENCODE_PASSWORD= line and add/update provider KEY=VALUE lines.
aws ssm put-parameter --name /opencode-bazook/<InstanceName>/secrets.env \
  --type SecureString --overwrite --value file://secrets.env --region <region>
rm -f secrets.env
```

Then refresh the local file and load the new environment into OpenCode:

```bash
sudo systemctl restart opencode-secrets.service
sudo systemctl restart opencode.service
sudo systemctl status opencode-secrets.service opencode.service --no-pager
```

Restarting `opencode-secrets.service` rewrites `/opt/opencode/secrets.env` from the parameter; restarting `opencode.service` makes the running server load the new protocol environment. Provider credentials managed inside OpenCode's own auth flow or database are separate from this env file. The default AWS-managed `aws/ssm` key encrypts the SecureString; customer-managed KMS keys are not supported by the instance policy.

To transfer an existing password to a fresh deployment, create the parameter before first boot with the desired env file:

```bash
chmod 0600 secrets.env
aws ssm put-parameter --name /opencode-bazook/<InstanceName>/secrets.env \
  --type SecureString --value file://secrets.env --region <region>
```

If the parameter does not exist at first boot, `fetch-secrets.sh` generates `OPENCODE_PASSWORD=$(openssl rand -hex 32)` and creates it with `PutParameter` without overwrite. When the parameter already exists, it reads with decryption. Replacing the instance with the same `instanceName` reuses the parameter and password. Changing `instanceName` uses a different parameter path and generates a new password unless you create that new parameter first.

### Change the server password

Rotating the password revokes every paired session because session tokens are signed with a key derived from the server password. Change it deliberately.

1. Update the Secrets parameter with the new `OPENCODE_PASSWORD` line (preserving provider keys), using `put-parameter --type SecureString --overwrite --value file://secrets.env`.
2. On the instance, refresh the local env file with `sudo systemctl restart opencode-secrets.service` and verify the new value is present in `/opt/opencode/secrets.env` without printing it unnecessarily.
3. Stop `opencode.service`, update the managed service password as `ubuntu`, start it, and verify health:

```bash
sudo systemctl stop opencode.service
opencode service set password '<new-password>'
sudo systemctl start opencode.service
sudo systemctl status opencode.service --no-pager
sudo bash -c 'set -a; . /opt/opencode/secrets.env; set +a; curl -fsS -u "opencode:${OPENCODE_PASSWORD}" http://127.0.0.1:49374/api/info'
```

`opencode service set password` writes `/home/ubuntu/.config/opencode/service.json`. The managed service uses that file; bootstrap, health checks, and the update script read `/opt/opencode/secrets.env`. Update both as above. Never update the local file or `service.json` alone.

## Update, replace, and reinstall

### Replacement semantics

EC2 `UserData` is derived from the CDK bootstrap asset URI. The Instance sets `userDataCausesReplacement: true`, and staging any change to the rendered bootstrap changes the asset hash/key/URI. Therefore any config or asset change that changes the rendered bootstrap replaces the EC2 instance instead of updating it in place. In practice almost all deployment context changes do this, including `exposure`, `hostname`, `opencodeVersion`, `backupRetentionDays`, `bucketName`, `instanceType`-independent tokens, scripts/assets, MOTD, Caddyfile, and Tailscale settings or `tailscaleAuthKeyParameterName`. Changing `instanceName` also changes the key pair name, Secrets parameter path, default Tailscale auth parameter, and tags. Changes to `subnetId` replace placement; an AMI change replaces the image; changing the key pair name replaces the key pair binding. CloudFormation may stop/start the instance when changing `instanceType`; verify interruption behavior for your account. Changes to `dnsMode`, `hostedZoneId`, or `recordName` in Caddy mode only affect the Route 53 record and do not replace the instance.

**Replacement warning.** Before any deploy expected to replace the instance:

1. Run a final S3 backup on the existing instance: `sudo /opt/opencode/bin/backup-sync.sh`. Optionally copy newer local artifacts/workspace changes out of the instance.
2. Take a snapshot before the replacing deploy if you need data newer than the last DLM snapshot:

   ```bash
   INSTANCE_ID=$(aws ec2 describe-instances --region <region> \
     --filters "Name=tag:Name,Values=<InstanceName>" "Name=instance-state-name,Values=running" \
     --query 'Reservations[0].Instances[0].InstanceId' --output text)
   VOLUME_ID=$(aws ec2 describe-volumes --region <region> \
     --filters "Name=attachment.instance-id,Values=$INSTANCE_ID" "Name=attachment.device,Values=/dev/sda1" \
     --query 'Volumes[0].VolumeId' --output text)
   aws ec2 create-snapshot --volume-id "$VOLUME_ID" --region <region> \
     --description "pre-replacement <InstanceName>" \
     --tag-specifications 'ResourceType=snapshot,Tags=[{Key=project,Value=opencode-bazook},{Key=managed-by,Value=cdk}]'
   ```

3. For Tailscale exposure, remove the owned handler and clean up the old device before replacing:
   - On the old instance if reachable: `sudo /opt/opencode/bin/tailscale-setup.sh remove`, then optionally `sudo tailscale logout`.
   - Delete or deauthorize the old Tailscale device in the admin console, or choose a new `tailscaleHostname`, to avoid duplicate MagicDNS names. Verify setup refuses on mismatch rather than creating duplicates.
   - If the configured SecureString held a single-use auth key that was already consumed, store a fresh tagged key in the parameter before deploy. Missing/invalid keys fail first boot; storing fresh avoids a manual `apply --reauth` recovery.
4. Deploy. The replacement loses the root EBS disk, `/home/ubuntu/workspace`, local `/opt/opencode/backups`, local service config, and Tailscale node state. It keeps the retained S3 bucket and backups, the Secrets parameter if `instanceName` is unchanged, and the stack-managed Elastic IP allocation. A changed `instanceName` or `bucketName` can create new SSM/S3 resources and leave old ones behind; verify drift and retained resources.
5. Wait for SSM registration and first boot. Check `/var/log/opencode-user-data.log` and `/var/log/opencode-bootstrap.log` or `sudo journalctl -u opencode-secrets.service opencode.service`. After bootstrap, restore OpenCode data from [S3 backups](#restore-state-from-s3-backups), re-clone Workspace repositories from upstream git remotes, and restore any local-only files from your snapshot/notes. Retrieve the new SSH private key if the key pair changed.

If you want a clean first boot, changing any UserData-rendering setting replaces the instance automatically; there is no in-place config sync step or loader-hash workflow.

### Tailscale exposure

`exposure=tailscale` replaces Caddy with Tailscale Serve for tailnet HTTPS or explicit Tailscale Funnel for public HTTPS. OpenCode still listens only on `127.0.0.1:49374`. Caddy is not installed or configured. The security group opens only inbound TCP 22; no Route 53 record is created. The stack still has one instance, one Elastic IP, one private retained S3 bucket, one DLM policy, and the same five outputs. `Hostname` and `OpenCodeUrl` use `tailscaleHostname`.

| Mode                                           | Entry point                      | Inbound security-group TCP | DNS and TLS                               | Access control                        |
| ---------------------------------------------- | -------------------------------- | -------------------------- | ----------------------------------------- | ------------------------------------- |
| `exposure=caddy` (default)                     | Caddy on public 80 and 443       | 22, 80, 443                | `manual` or `route53`, Caddy certificates | OpenCode auth                         |
| `exposure=tailscale`, `tailscaleAccess=serve`  | Tailscale Serve on tailnet HTTPS | 22 only                    | `manual` only, Tailscale certificate      | Tailnet grants/ACLs and OpenCode auth |
| `exposure=tailscale`, `tailscaleAccess=funnel` | Tailscale Funnel on public HTTPS | 22 only                    | `manual` only, Tailscale certificate      | Anyone with the URL and OpenCode auth |

#### Prerequisites

- Use a Tailscale tailnet with admin access. `tailscaleHostname` must be exact `<device-label>.<tailnet-label>.ts.net` with lowercase DNS labels, one tailnet label, no scheme, and no trailing dot. It is not the CDK `hostname` value. Use an existing MagicDNS suffix.
- Enable **MagicDNS** and **HTTPS Certificates** for the tailnet in the Tailscale admin console. Setup checks `.CertDomains` before Serve or Funnel and fails closed if no certificate domain covers `tailscaleHostname`.
- Define the node tag `tag:opencode-bazook` and grant tailnet access to the chosen HTTPS port. Setup verifies the node has this tag and that MagicDNS matches the configured suffix. This example policy fragment is for the admin console; adapt it to your tailnet. The stack never edits tailnet policy:

```json
{
  "tagOwners": {
    "tag:opencode-bazook": ["autogroup:admin"]
  },
  "grants": [
    {
      "src": ["autogroup:member"],
      "dst": ["tag:opencode-bazook"],
      "ip": ["443"]
    }
  ],
  "nodeAttrs": [
    {
      "target": ["tag:opencode-bazook"],
      "attr": ["funnel"]
    }
  ]
}
```

Adjust the grant source, destination port, and `nodeAttrs` for your policy. The destination port is `443`, `8443`, or `10000`. Omit the Funnel node attribute unless you intend to use Funnel. Public Funnel access is not protected by tailnet grants and is gated only by OpenCode authentication.

- Create a tagged auth key in the Tailscale admin console for `tag:opencode-bazook`. Use a preauthorized, non-ephemeral key, preferably single-use with a short expiry. Save it locally as `tailscale-auth.key` with mode `0600` and store it in an operator-managed Parameter Store SecureString in the deployment account and region. The default parameter path is `/opencode-bazook/<InstanceName>/tailscale-auth-key`; override only the public name/path with optional `-c tailscaleAuthKeyParameterName=...`:

  ```bash
  chmod 0600 tailscale-auth.key
  aws ssm put-parameter \
    --name /opencode-bazook/<InstanceName>/tailscale-auth-key \
    --type SecureString --value file://tailscale-auth.key --region <region>
  ```

  Use `--overwrite` only when rotating. Use the default AWS-managed `aws/ssm` key; the stack creates no customer-managed KMS key and no `kms:Decrypt` statement. Never put the auth key value in CDK context, user data, templates, outputs, `secrets.env`, MOTD, logs, or backups. Only `tailscaleAuthKeyParameterName` is read as public config; an unknown `tailscaleAuthKey` context key is ignored.

- Only tagged auth keys are supported. OAuth client enrollment, Headscale, `--login-server`, custom Tailscale domains, and multi-label tailnet suffixes are not supported.
- The instance needs outbound IPv4 access to Tailscale control and DERP servers. The security group allows all IPv4 egress. Inbound UDP 41641 is not opened; Tailscale uses its outbound tunnel, NAT traversal, and DERP.

#### Deploy Tailscale Serve or Funnel

Serve is the default Tailscale access mode and the non-public option. Deploy with:

```bash
pnpm --filter @opencode-bazook/infra run deploy --profile <profile> \
  -c exposure=tailscale -c tailscaleHostname=box.tail1234.ts.net
```

Explicit Funnel on a non-default port:

```bash
pnpm --filter @opencode-bazook/infra run deploy --profile <profile> \
  -c exposure=tailscale -c tailscaleHostname=box.tail1234.ts.net \
  -c tailscaleAccess=funnel -c tailscaleHttpsPort=8443
```

Tailscale mode requires `dnsMode=manual` (default) and rejects `dnsMode=route53` and `tlsMode=http`. `tailscaleHttpsPort` accepts only `443`, `8443`, or `10000`. `OpenCodeUrl` includes `:8443` or `:10000` when the port is not 443.

There is no Tailscale deployment trigger, Lambda, custom resource, bucket auth-key object, bucket setup-script object, or loader. The full rendered `tailscale-setup.sh` is part of the CDK bootstrap asset and installed at `/opt/opencode/bin/tailscale-setup.sh` mode `0750` during first boot. `bootstrap-tailscale.sh` enables OpenCode and cron, then runs `tailscale-setup.sh apply`. The setup script reads the auth key directly from Parameter Store using the instance role's scoped `ssm:GetParameter` when enrollment or `--reauth` is needed.

The standalone `pnpm --filter @opencode-bazook/infra run render:tailscale-setup` command remains available for offline inspection of the rendered script (for example, to review config before deploy):

```bash
CDK_DEFAULT_ACCOUNT=<account> CDK_DEFAULT_REGION=<region> \
  pnpm --filter @opencode-bazook/infra run render:tailscale-setup \
  -c exposure=tailscale -c tailscaleHostname=<device>.<tailnet>.ts.net \
  > tailscale-setup.rendered.sh
```

Include `-c instanceName=...`, `-c bucketName=...`, `-c tailscaleAccess=funnel`, and `-c tailscaleHttpsPort=8443` or `10000` when inspecting the exact deployment output.

#### Fresh deployment: deploy and verify

A fresh Tailscale deployment needs no manual S3 upload and no SSH `apply` step, but it does require the Parameter Store SecureString to be readable by the instance role. Prepare it as above and deploy. The stack deploy returns before bootstrap finishes. Do not race bootstrap because SSH is available; wait for bootstrap completion or failure in `/var/log/opencode-bootstrap.log`.

1. Deploy the stack with `exposure=tailscale` as above.
2. Wait for the instance and bootstrap. A missing, empty, non-SecureString, or unreadable auth key does not fail CloudFormation deployment; it fails first-boot `apply` with an actionable message naming the parameter. Until setup succeeds, the MOTD prints `Tailscale Serve not configured` with recovery instructions instead of a dead URL. `Hostname` and `OpenCodeUrl` describe the intended endpoint and become live only after `apply` succeeds.
3. Inspect recovery status with the installed script (prints the state file read-only):

   ```bash
   ssh -i <InstanceName>-key.pem ubuntu@<PublicIp> \
     'sudo tail -n 200 /var/log/opencode-bootstrap.log'
   ssh -i <InstanceName>-key.pem ubuntu@<PublicIp> \
     'sudo /opt/opencode/bin/tailscale-setup.sh status'
   ```

   With SSM: `aws ssm start-session --target <InstanceId> --region <region>`.

4. For recovery after a failed enrollment, expired key, or rotation, update the Parameter Store SecureString with a fresh tagged key, then run `sudo /opt/opencode/bin/tailscale-setup.sh apply` or `apply --reauth` for an already enrolled node. No bucket refresh step exists because the script reads SSM directly. Deleting the auth key or device from the admin console revokes node access separately.

#### Verify Tailscale Serve or Funnel

Check the security group ports (Tailscale mode opens only TCP 22):

```bash
aws ec2 describe-security-groups --region <region> \
  --filters "Name=tag:Name,Values=<InstanceName>-sg" \
  --query 'SecurityGroups[0].IpPermissions[].[IpProtocol,FromPort,IpRanges[0].CidrIp]' --output table
```

Expect only TCP 22 from `0.0.0.0/0` in Tailscale mode; no 80 or 443 and no IPv6 ranges. Check the node identity, certificate domains, Serve status, and ownership state on the instance:

```bash
ssh -i <InstanceName>-key.pem ubuntu@<PublicIp> \
  'sudo tailscale status --json | jq "{BackendState, DNSName: .Self.DNSName, Tags: .Self.Tags, CertDomains}"'
ssh -i <InstanceName>-key.pem ubuntu@<PublicIp> \
  'sudo tailscale serve status --json; sudo cat /opt/opencode/tailscale-serve.state'
ssh -i <InstanceName>-key.pem ubuntu@<PublicIp> \
  'sudo /opt/opencode/bin/tailscale-setup.sh status; tailscale version'
```

Expect `BackendState = Running`, `Self.DNSName` matching `tailscaleHostname` ignoring the trailing dot, `Self.Tags` containing `tag:opencode-bazook`, `CurrentTailnet.MagicDNSSuffix` matching the configured suffix, `CertDomains` covering `tailscaleHostname`, and Tailscale `>=1.52.0`. The state file `/opt/opencode/tailscale-serve.state` is root-owned mode `0600` and looks like:

```text
{"version":1,"hostname":"box.tail1234.ts.net","hostport":"box.tail1234.ts.net:443","port":443,"access":"serve","target":"http://127.0.0.1:49374"}
```

Live Serve status should show the exact handler at that hostport and port with `HTTPS == true`. `.AllowFunnel[hostport]` is `true` only for Funnel. The handler target is always `http://127.0.0.1:49374`. Never run `tailscale serve reset`, `tailscale funnel reset`, or legacy `--reset`. Setup preserves unrelated handlers and ports.

Verify access from a granted tailnet device with `OpenCodeUrl` or the MOTD:

```bash
curl -fsS https://box.tail1234.ts.net
```

For Serve, confirm an ungranted tailnet device and the public internet are denied. `http://<PublicIp>` and `https://<PublicIp>` must be refused because only TCP 22 is open. OpenCode authentication still protects the UI after network reachability. For Funnel, anyone with the public URL can reach OpenCode while Funnel is active; verify public reachability deliberately and confirm the Funnel warning in the MOTD. A reboot should leave Serve registered through Tailscale `--bg` persistence without rerunning bootstrap. Verify `tailscaled.service` and Serve status. Serve proxy throughput can be lower than Caddy; use the [SSH loopback tunnel](#connect-from-a-local-tui) if needed or replace back to Caddy.

#### Funnel warning and admin approval

Tailscale Funnel exposes OpenCode to the public internet, not just the tailnet. Anyone with the URL can reach the OpenCode login page; only OpenCode authentication stops them. Tailnet ACLs and grants do not protect a Funnel endpoint. Tailscale advises against Funnel for sensitive data. Use it only when public exposure is explicitly required.

Funnel requires the node attribute or admin enablement for the node, MagicDNS, HTTPS Certificates, and a supported port: `443`, `8443`, or `10000`. `--yes` only suppresses local Tailscale CLI prompts; it cannot grant tailnet admin or node-attribute approval. Setup prints the public-access warning before Funnel registration. If the Funnel command runs but `.AllowFunnel[hostport]` does not become `true` (for example when approval is pending), setup fails without writing the ownership state file and prints prerequisites. The MOTD prints the Funnel public warning only when Funnel is configured and live `AllowFunnel` is active. Turning Funnel off requires explicit `remove` or replacing to another config. Setup never silently downgrades a live public handler to Serve.

#### Diagnostics and recovery

Inspect setup output, state, Tailscale service logs, and connectivity:

```bash
sudo /opt/opencode/bin/tailscale-setup.sh status
sudo systemctl status tailscaled.service --no-pager
sudo journalctl -u tailscaled.service -n 100 --no-pager
sudo tailscale serve status --json
sudo cat /opt/opencode/tailscale-serve.state
tailscale netcheck
aws ssm get-parameter --name /opencode-bazook/<InstanceName>/tailscale-auth-key --with-decryption --region <region> --query 'Parameter.Type' --output text
```

The last command checks only the parameter type; never print the key value unnecessarily. Common failures and recovery:

- **Missing or unreadable SecureString parameter.** First-boot `apply` fails with a message naming the configured parameter (default `/opencode-bazook/<InstanceName>/tailscale-auth-key` or your override). It handles `ParameterNotFound`, access denied for `ssm:GetParameter`, KMS decrypt failures, non-SecureString parameters, and missing/empty values. The stack deployment itself does not read the secret and may already have completed. Create or update the parameter as a SecureString in the deployment region and run `sudo /opt/opencode/bin/tailscale-setup.sh apply` (or `apply --reauth`). Confirm the instance role has `ssm:GetParameter` on the exact ARN (Tailscale exposure only); recreate the stack with `exposure=tailscale` if the stack was originally Caddy.
- **Expired, consumed, or rejected auth key.** `tailscale up` fails; store a fresh tagged preauthorized key in the SecureString and rerun `apply` (or `apply --reauth` for an already enrolled node). A single-use key is consumed on first enrollment, so plan a fresh key for any later reauth or replacement. Never log or paste the key.
- **MagicDNS or HTTPS Certificates disabled, or certificate does not cover hostname.** Setup fails before Serve/Funnel if `.CertDomains` does not cover `tailscaleHostname`. Enable MagicDNS and HTTPS Certificates in the admin console, confirm `CertDomains` covers the hostname, and rerun `apply`.
- **Wrong MagicDNS name, suffix, or tag.** Verification prints observed vs expected DNS name, suffix, and tags and refuses before Serve/Funnel. Delete/deauthorize the conflicting or old device in the admin console, or create a new tagged key and run `sudo /opt/opencode/bin/tailscale-setup.sh apply --reauth`. This commonly happens after replacing an instance while the old node still holds the hostname. Setup fails closed instead of creating a suffixed duplicate.
- **State mismatch or malformed state.** If `/opt/opencode/tailscale-serve.state` exists but is malformed, not root-owned, or does not match configured hostname, port, access, or target, `apply` refuses and prints state and live status without mutating. Inspect both before deliberate cleanup. `remove` also requires the recorded exact handler and visibility.
- **Port collision or handler drift.** Setup refuses without overwriting or resetting. Typical refusals are an unrelated web handler on the same `:port`, a TCP port without HTTPS, an orphan HTTPS listener without our web handler, exact-handler or target drift, missing HTTPS flag, or a live public Funnel handler when Serve is desired. The refusal prints current state and live status and suggests choosing `tailscaleHttpsPort=8443` or `10000`, or `remove`. Recover by removing an unrelated handler only if you own it, or deploy with `-c tailscaleHttpsPort=8443` or `10000` (this replaces the instance because it changes rendered bootstrap/UserData; snapshot/backup/cleanup first). Never use `serve reset`, `funnel reset`, or `--reset`.
- **Lock contention.** `apply` or `remove` fails if another command holds `/run/opencode-tailscale.lock`, such as bootstrap's first-boot `apply`. Wait for bootstrap to complete/fail in `/var/log/opencode-bootstrap.log`, then retry. Do not delete the lock file while a command runs.
- **Tailscale package/version or connectivity failure.** Setup configures the official Tailscale Ubuntu apt repository and requires `>=1.52.0`. Inspect `tailscale version`, apt output, `journalctl -u tailscaled.service`, and `tailscale netcheck`. Ensure outbound IPv4 egress/control/DERP access works.

#### Auth-key rotation and Serve removal

Auth-key rotation does not change user data or replace the instance. The SecureString is the source of truth. Create a new tagged preauthorized key and overwrite the parameter, then revisit the node:

```bash
chmod 0600 tailscale-auth-new.key
aws ssm put-parameter \
  --name /opencode-bazook/<InstanceName>/tailscale-auth-key \
  --type SecureString --overwrite --value file://tailscale-auth-new.key --region <region>
ssh -i <InstanceName>-key.pem ubuntu@<PublicIp> \
  'sudo /opt/opencode/bin/tailscale-setup.sh apply --reauth; sudo /opt/opencode/bin/tailscale-setup.sh status'
```

`apply --reauth` reads the auth key directly from the SecureString and runs `tailscale up --force-reauth`. Without `--reauth`, an already Running verified node skips the auth key fetch. The script does not write/delete the parameter and never logs the key. Temporary auth key files under `/run/opencode-tailscale.*` are shredded/removed on exit. Revoke the old key and delete/deauthorize the old device in the Tailscale admin console as appropriate. The installed `/opt/opencode/bin/tailscale-setup.sh` is a normal installed asset, not a loader; it needs no bucket object refresh.

Remove only the owned Serve or Funnel handler:

```bash
sudo /opt/opencode/bin/tailscale-setup.sh remove
```

`remove` verifies the recorded state matches live owned handler and visibility, runs only the mode-specific `tailscale serve --https=<port> off` or `tailscale funnel --https=<port> off`, confirms the handler is gone, and deletes only `/opt/opencode/tailscale-serve.state`. If no state file exists it reports `no owned Tailscale Serve handler recorded` and exits 0. It does not touch unrelated ports/handlers, stop/disable `tailscaled`, uninstall Tailscale, log out the node, modify Parameter Store, or touch tailnet devices. To decommission fully, run `remove` while reachable, optionally `sudo tailscale logout`, delete the device in the Tailscale admin console, revoke keys, and delete the SecureString parameter if no longer needed.

### Moving between Caddy and Tailscale

On EC2, changing `exposure` changes the rendered bootstrap asset and `UserData`, and changes the security group ingress. That replaces the instance; there is no in-place sync path.

1. Run a final backup and snapshot. Record current settings and save any workspace changes to git.
2. If leaving Tailscale, run `sudo /opt/opencode/bin/tailscale-setup.sh remove` and optionally `sudo tailscale logout`, then delete/deauthorize the old device in the admin console. Prepare the new Caddy hostname/DNS.
3. If moving to Tailscale, create the tagged auth key SecureString at the resolved path for the new instance name, prepare MagicDNS/HTTPS/grants/policy, and ensure `dnsMode=manual` and `tlsMode` not `http`.
4. Deploy the new config. Expect instance replacement, security-group port changes, new UserData/asset, and Route 53 record creation/removal as appropriate. Retrieve the private key if the key pair changed.
5. Wait for bootstrap. Restore OpenCode database/config from S3 backups (if the bucket is retained) and Workspace from git. Update manual DNS records to the new `PublicIp` if the Elastic IP changed; in stack Route 53 mode the record updates automatically. Re-clone workspaces and verify health.

### DNS and TLS modes (Caddy exposure only)

These settings apply only when `exposure=caddy`, the default. Under `exposure=tailscale`, CDK rejects `dnsMode=route53` and `tlsMode=http`. No Route 53 record, Caddy service, or Let's Encrypt certificate is created. Tailscale Serve and Funnel use Tailscale-issued certificates when MagicDNS and HTTPS Certificates are enabled. `hostname`, `dnsMode`, `recordName`, and `tlsMode=auto` remain validated but are unused by Tailscale outputs/assets.

In the default Caddy `tlsMode=auto`, Caddy uses the configured `hostname` as its site address. Caddy listens publicly on TCP 80 and 443, redirects HTTP to HTTPS, obtains and renews Let's Encrypt certificates with HTTP-01, and proxies WebSocket and SSE traffic to `127.0.0.1:49374`. OpenCode stays on loopback. Caddy adds no authentication layer.

The security group opens inbound TCP 22, 80, and 443 for IPv4 only. Tailscale mode opens only 22. Public HTTPS also requires a DNS record for `hostname` pointing at the `PublicIp` output (the Elastic IP).

With `tlsMode=http`, Caddy uses a `:80` catch-all site and proxies to `127.0.0.1:49374`. It does not request certificates and does not use `hostname`. There is no TLS. Use only for testing or trusted networks.

In `manual` DNS mode, create an `A` record at any DNS provider:

- Name: the configured `hostname`, for example `opencode.example.com`.
- Type: `A`.
- Value: the stack `PublicIp` output (Elastic IP).
- TTL: provider default or 300 seconds.

For Cloudflare, set the record to **DNS only** (grey cloud). Let's Encrypt HTTP-01 validation must reach Caddy on port 80. Caddy retries certificate issuance until DNS resolves to the Elastic IP.

In `route53` mode, CDK creates one `A` record in the supplied hosted zone. The name is `recordName` (default `hostname`), and it targets `PublicIp`. CDK manages only the record, not the hosted zone. No AAAA record is created. TTL is 5 minutes.

### Verify HTTPS and Caddy (Caddy exposure only)

After deployment and DNS propagation:

```bash
dig +short <Hostname>
curl -I http://<Hostname>
curl -I https://<Hostname>
ssh -i <InstanceName>-key.pem ubuntu@<PublicIp>
sudo systemctl status caddy --no-pager
sudo journalctl -u caddy -b --no-pager
```
