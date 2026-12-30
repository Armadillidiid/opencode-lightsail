# OpenCodeBazook: OpenCode on AWS EC2

This CDK stack deploys one persistent [OpenCode](https://opencode.ai) server on one Amazon EC2 instance in an existing IPv4 subnet with internet-gateway or NAT-gateway egress. Browser and terminal clients connect over HTTPS through Caddy or Tailscale Serve/Funnel. Sessions, tools, and shell commands keep running on the instance.

Each Deployment creates its own CloudFormation stack named `OpenCodeBazook-<deploymentId>` (see [ADR 0006](docs/adr/0006-one-stack-per-deployment.md)). Every deployment path, including manual CDK CLI synthesis and deploy, requires `deploymentId` as a lowercase UUID (for example `123e4567-e89b-12d3-a456-426614174000`); there is no fixed-stack or legacy naming fallback. The Local connector generates the Deployment id and exposes the stack name as `stackId`. The OpenCodeBazook identity is project `opencode-bazook`, default display/tag `instanceName` `opencode-bazook`, default backup bucket `opencode-bazook-<deploymentId>`, Parameter Store paths under `/opencode-bazook/<deploymentId>/`, and canonical tags `project=opencode-bazook`, `managed-by=cdk`, `deployment=<deploymentId>`, and `opencode-bazook-version=<infra package version>` applied to every taggable stack resource (untaggable exceptions are listed in the [architecture](docs/architecture.md#resource-tags-and-untaggable-exceptions)). The default EC2 key pair is `opencode-bazook-<deploymentId>-key`.

## Architecture

```mermaid
flowchart LR
  C["Browser / Local TUI"] -->|"HTTPS + WebSocket"| E["Caddy (default) or Tailscale Serve / Funnel"]
  subgraph EC2["EC2 instance in existing IPv4 subnet"]
    E --> OC["OpenCode server 127.0.0.1:49374"]
    OC --> DB[("SQLite")]
    OC --> BK["backups/"]
  end
  BK -->|"cron sync 04:30 UTC"| S3[("S3 backup bucket (retained)")]
  DLM["DLM snapshots 03:00 UTC"] -.->|"root EBS volume"| DB
  SSM["SSM SecureString secrets.env"] -->|"opencode-secrets.service"| OC
  TS["SSM SecureString tailscale-auth-key"] -.->|"direct read on apply"| E
```

OpenCode listens only on `127.0.0.1:49374`. Caddy or Tailscale terminates HTTPS and proxies WebSocket and SSE traffic to that address. The stack resolves an existing IPv4 subnet with internet-gateway or NAT-gateway egress and creates no VPC, subnet, internet gateway, NAT gateway, or route-table resources. It emits an encrypted 80 GiB gp3 root volume, a private retained S3 backup bucket, a DLM daily snapshot policy, SSH key pair, SSM Session Manager access, and SSM Parameter Store secrets, plus an Elastic IP only for internet-gateway placement. The Instance has a CloudFormation creation policy that waits for bootstrap readiness (up to 10 minutes) before stack creation completes; a failed or timed-out bootstrap rolls back and deletes the failed Instance and the Deployment fails. See [Architecture](docs/architecture.md) for the stack layout, IAM permissions, first-boot order, and trust boundaries.

## Repository layout

This repository is a pnpm workspace with the root package `opencode-bazook` as orchestrator. Workspace-wide commands run from the repo root (`pnpm install`, `pnpm lint`, `pnpm lint:fix`, `pnpm format`, `pnpm format:check`, `pnpm typecheck`, `pnpm test`).

```text
apps/
  web/        @opencode-bazook/web (private app package)
  server/     @opencode-bazook/server (Local connector CLI, bin opencode-bazook-connector)
packages/
  contracts/       @opencode-bazook/contracts (private; shared Effect Schema/HttpApi contracts)
  client-runtime/  @opencode-bazook/client-runtime (private; browser-safe Effect connector runtime)
  infra/           @opencode-bazook/infra (CDK app, deployment assets, offline render script)
```

Dependency direction: `packages/contracts` ← `packages/client-runtime` ← `apps/web`, and `packages/contracts` → `apps/server` (bundled into the published artifact). `packages/contracts` imports only `effect` and local modules; `packages/client-runtime` imports only `effect`, `@opencode-bazook/contracts`, and local modules; `apps/web` never imports `apps/server`; and `apps/server` never imports `apps/web` or `packages/client-runtime`. `packages/contracts/test/import-boundaries.test.ts` enforces both the source imports and workspace package manifests.

Run CDK commands through the infrastructure package:

```bash
pnpm --filter @opencode-bazook/infra run <script>
```

The package scripts are `cdk`, `synth`, `diff`, `deploy`, `destroy`, `render:tailscale-setup`, and `typecheck`. CDK files such as `cdk.context.json` and `cdk.out` live under `packages/infra/`.

## Exposure modes

**Tailscale Serve is the recommended mode.** It keeps OpenCode on your tailnet and opens no public port 80 or 443. Inbound TCP is SSH 22 only. Access requires a tailnet grant or ACL, plus OpenCode authentication.

Use **Tailscale Funnel** only when you need public access. It exposes fewer host ports and hides the instance origin compared with Caddy, but anyone with the URL can reach OpenCode. Tailnet grants do not protect Funnel. Tailscale advises against Funnel for sensitive data.

**Caddy** is the default when you omit `exposure`. It is a supported fallback that serves public HTTPS on ports 80 and 443.

| Mode                                           | Entry point              | Inbound security-group TCP |
| ---------------------------------------------- | ------------------------ | -------------------------- |
| `exposure=tailscale`, `tailscaleAccess=serve`  | Tailscale Serve, tailnet | 22 only                    |
| `exposure=tailscale`, `tailscaleAccess=funnel` | Tailscale Funnel, public | 22 only                    |
| `exposure=caddy`, default                      | Caddy, public            | 22, 80, 443                |

All modes open SSH 22 to IPv4 and allow IPv4 egress. IPv6 is not configured. `exposure=caddy` requires an internet-gateway subnet. `exposure=tailscale` accepts internet-gateway or NAT-gateway egress; the resolver prefers an internet gateway and uses NAT only when no usable IGW subnet exists. On NAT placement there is no public IPv4 address or Elastic IP, `PublicIp` is an empty string while all five outputs remain, and direct internet SSH is unavailable despite the open TCP 22 rule; use SSM Session Manager. Tailscale Serve and Funnel work over outbound NAT egress.

## Requirements

- Node.js 24, pnpm 11, AWS CLI v2, and credentials for the target account with EC2 network lookup permissions at synthesis time.
- For one-time password reveal through the Local connector, credentials need `ssm:GetParameter` on the deployment's Secrets parameter (decrypt via the default `aws/ssm` key). Without it the Deployment still succeeds, but reveal is unavailable with permission guidance.
- AWS CDK bootstrapped in the target account and region for direct CDK CLI commands, or credentials that let the Local connector auto-bootstrap a fresh account or region. `CDK_DEFAULT_ACCOUNT` and `CDK_DEFAULT_REGION` select them. The region defaults to `eu-west-2`. See [before you deploy](docs/runbook.md#before-you-deploy).
- An existing VPC subnet with an active IPv4 `0.0.0.0/0` route to an internet gateway (`igw-`) or NAT gateway (`nat-`). Caddy exposure requires an internet-gateway subnet; Tailscale exposure accepts either. Missing or non-active route state, transit-gateway, instance, network-interface, peering, and other targets are rejected. The subnet Availability Zone must offer the chosen `instanceType` (default `t3.medium`). Effective per-subnet VPC Block Public Access state must allow egress: IGW candidates reject `block-ingress` and `block-bidirectional`; NAT candidates reject only a `block-bidirectional` NAT gateway subnet; any failure to resolve the NAT gateway subnet's BPA state (lookup error or no matching NAT gateway or gateway subnet) counts as not cut off, including denied `DescribeNatGateways` on a shared VPC. The resolver uses effective per-subnet state and does not call the global BPA options or exclusions APIs. The stack does not create VPC resources. Without explicit `subnetId`, it uses the region default VPC or the region's only VPC, preferring IGW over NAT and breaking ties by subnet ID; explicit `subnetId` pins use the same checks. See [existing network requirements](docs/runbook.md#existing-network-requirements).
- A DNS zone for `hostname` in Caddy mode, or the Tailscale prerequisites below.

## Deploy Tailscale Serve

Replace `<deploymentId>` in the manual CDK commands with a lowercase UUID (for example `123e4567-e89b-12d3-a456-426614174000`). The stack is named `OpenCodeBazook-<deploymentId>` and derived resource names match that id. Hostnames, Route 53 record names, and Tailscale hostnames must be unique per Deployment; uniqueness is operator-owned and there is no cross-stack validation or DNS retain behavior.

In the Tailscale admin console, enable MagicDNS and HTTPS Certificates. Define `tag:opencode-bazook` with access grants. Create a preauthorized tagged auth key. Keep the key secret. Never put it in CDK context or commit it.

Store the auth key in a Parameter Store SecureString that you manage before you deploy. The default parameter path is `/opencode-bazook/<deploymentId>/tailscale-auth-key`. Override the name or path with the optional `tailscaleAuthKeyParameterName` context key. Never put the value in context.

```bash
chmod 0600 tailscale-auth.key
aws ssm put-parameter \
  --name /opencode-bazook/<deploymentId>/tailscale-auth-key \
  --type SecureString --value file://tailscale-auth.key --region <region>

pnpm install
pnpm --filter @opencode-bazook/infra run deploy --profile <profile> \
  -c deploymentId=<deploymentId> \
  -c exposure=tailscale -c tailscaleHostname=<device>.<tailnet>.ts.net
```

`tailscaleHostname` is a lowercase MagicDNS FQDN such as `box.tail1234.ts.net`. `tailscaleAccess` defaults to `serve`. Tailscale mode rejects `dnsMode=route53` and `tlsMode=http`.

First-boot bootstrap installs the full rendered `tailscale-setup.sh` from the CDK bootstrap asset at `/opt/opencode/bin/tailscale-setup.sh` and runs `apply`. The script reads the SecureString directly from Parameter Store with the instance role, enrolls the node with `tag:opencode-bazook`, verifies identity and certificates, and registers Serve. There is no deployment trigger, Lambda, bucket object, or script loader. The stack waits for bootstrap readiness for up to 10 minutes; a missing or invalid auth key fails first-boot `apply`, signals CloudFormation failure, and rolls back the deployment, so fix the key and redeploy. On an already running Instance the MOTD prints `Tailscale Serve not configured` with recovery steps. See [Tailscale exposure](docs/runbook.md#tailscale-exposure) for policy examples, verification, rotation, and cleanup.

To rotate the auth key, overwrite the SecureString with a fresh tagged key and run `sudo /opt/opencode/bin/tailscale-setup.sh apply --reauth` on the instance. A single-use key is consumed on enrollment, so store a fresh key before reauth or instance replacement.

Changing configuration that changes the rendered bootstrap asset or `UserData` replaces the instance. Run a final backup, take a snapshot, and delete or deauthorize the old Tailscale device before replacing. The retained backup bucket, Secrets parameter (same Deployment id and stack), and the Elastic IP (internet-gateway placement only) survive replacement; the root disk, Workspace, local backups, and Tailscale node state do not. NAT placement has no Elastic IP; changing placement between IGW and NAT creates or releases it. Deploying with a different `deploymentId` creates an independent stack rather than replacing this Deployment. See [replacement semantics](docs/runbook.md#update-replace-and-reinstall).

The standalone render command is available for offline inspection. Deployment does not need it.

```bash
CDK_DEFAULT_ACCOUNT=<account> CDK_DEFAULT_REGION=<region> \
  pnpm --filter @opencode-bazook/infra run render:tailscale-setup \
  -c deploymentId=<deploymentId> \
  -c exposure=tailscale -c tailscaleHostname=<device>.<tailnet>.ts.net \
  > tailscale-setup.rendered.sh
```

Open `OpenCodeUrl` from a granted tailnet device. Only TCP 22 should be open.

## Deploy Tailscale Funnel

**Funnel is public.** Anyone with the URL can reach OpenCode, and tailnet grants do not protect it. Funnel requires the `funnel` node attribute and admin enablement. It supports ports `443`, `8443`, and `10000`.

```bash
pnpm --filter @opencode-bazook/infra run deploy --profile <profile> \
  -c deploymentId=<deploymentId> \
  -c exposure=tailscale -c tailscaleHostname=<device>.<tailnet>.ts.net \
  -c tailscaleAccess=funnel -c tailscaleHttpsPort=8443
```

Use the same SecureString setup as Serve. Keep `-c tailscaleAccess=funnel -c tailscaleHttpsPort=8443` in the deploy command. The auth key is read directly from Parameter Store on first boot.

## Deploy Caddy

Omit `exposure` to use Caddy, the default. Caddy requires internet-gateway placement, so a NAT-only VPC or pinned NAT subnet is rejected for `exposure=caddy`.

```bash
pnpm --filter @opencode-bazook/infra run deploy --profile <profile> \
  -c deploymentId=<deploymentId> -c hostname=<your-domain>
```

Point DNS at `PublicIp` with an `A` record. For Cloudflare, use DNS only. Caddy obtains HTTPS certificates after DNS resolves. Use `dnsMode=route53` with `hostedZoneId` to create the record in Route 53. Use `tlsMode=http` only for plain HTTP testing. See [DNS and TLS modes](docs/runbook.md#dns-and-tls-modes-caddy-exposure-only).

## First login

The stack creates an ED25519 key pair named `opencode-bazook-<deploymentId>-key`. EC2 stores the private key in the SSM SecureString parameter `/ec2/keypair/<key-pair-id>`. Retrieve it with:

```bash
KEY_ID=$(aws ec2 describe-key-pairs --key-names opencode-bazook-<deploymentId>-key \
  --region <region> --query 'KeyPairs[0].KeyPairId' --output text)
aws ssm get-parameter --name "/ec2/keypair/$KEY_ID" --with-decryption \
  --region <region> --query Parameter.Value --output text > opencode-bazook-<deploymentId>-key.pem
chmod 400 opencode-bazook-<deploymentId>-key.pem
ssh -i opencode-bazook-<deploymentId>-key.pem ubuntu@<PublicIp>
```

On internet-gateway placement, `<PublicIp>` is the Elastic IP. On NAT placement, `PublicIp` is an empty string and the instance has no public IPv4 address, so direct internet SSH is unavailable even though TCP 22 remains open in the security group. Use SSM Session Manager on NAT placement or whenever SSH is unavailable:

```bash
aws ssm start-session --target <InstanceId> --region <region>
```

Read the generated password from the Secrets parameter or on the instance:

```bash
aws ssm get-parameter --name /opencode-bazook/<deploymentId>/secrets.env \
  --with-decryption --region <region> --query Parameter.Value --output text
sudo cat /opt/opencode/secrets.env
```

For a fresh deployment where the Secrets parameter did not exist before deploy, the succeeded Deployment screen in the frontend also offers an explicit **Reveal password once** button. The Local connector checks parameter existence before deploy, holds a newly generated password only in memory, and serves it at most once: reloading before clicking still allows reveal, while after clicking or after connector restart it is never offered again. Existing Secrets parameters are not revealed, and missing `ssm:GetParameter` or decrypt permission still lets the Deployment succeed while showing permission guidance. No password enters snapshots, summaries, events, logs, URLs, browser storage, or persisted connector state. The Secrets parameter, SSH/SSM Session Manager, and MOTD remain the break-glass sources.

Open `OpenCodeUrl` and sign in with `OPENCODE_PASSWORD`. The MOTD shows the URL, status, workspace, and pairing commands. In Tailscale mode, it shows recovery steps until Serve or Funnel is configured and verified. See [access and secrets](docs/runbook.md#access-and-secrets) for provider-key updates, password changes, and SSM operations.

## Connect clients

Open `OpenCodeUrl` in a browser. To create a pairing link or connect a local TUI:

```bash
opencode pair --url <OpenCodeUrl>
OPENCODE_PASSWORD='<password>' opencode --server <OpenCodeUrl>
```

See [connect and inspect](docs/runbook.md#connect-and-inspect) and the [OpenCode web docs](https://opencode.ai/docs/cli/web/).

## Local connector

The Local connector CLI runs on the operator's computer and lets the hosted frontend call local infrastructure operations:

```bash
opencode-bazook-connector [--port <n>] [--profile <name>] [--yes] [--open] [--help] [--version]
```

It binds only to loopback `127.0.0.1`, prints the warning `This allows <web-origin> to access your AWS CLI and any authenticated contexts.` (orange on an interactive TTY, plain otherwise), and asks `Do you accept?` before starting unless you pass `--yes`. `--port <n>` and `--port=<n>` select the loopback port as an integer from `1` to `65535`. Precedence is the CLI flag, then the `PORT` environment variable, then `48456`. Invalid or missing `--port` values print usage to stderr and exit `2`.

After consent, startup resolves the AWS profile: `--profile <name>` or `--profile=<name>` wins; otherwise an interactive TTY prompts with `AWS profile (optional)` (blank keeps `AWS_PROFILE`/`AWS_DEFAULT_PROFILE` and the default credential chain, while an explicit `default` selects that AWS profile); non-interactive runs never prompt. `--yes` skips only consent and still prompts for a profile on a TTY unless `--profile` is given. Startup then verifies `aws sts get-caller-identity`; on an interactive TTY a `Checking AWS authentication...` spinner accompanies the check, and when unauthenticated an orange warning `Not logged in to AWS. Starting CLI login...` precedes `aws login` (or `aws sso login --profile <name>` for an IAM Identity Center profile detected in AWS config) with child output on stderr, one re-check, and `Authenticated as: <arn>` on success. Non-interactive terminals skip login and fail with guidance. An explicit profile missing from AWS config or credentials fails fast without creating it. Missing or unsupported AWS CLI v2 login support fails with upgrade guidance. Prompts and login output go to stderr; authentication failure exits non-zero before token generation, server start, or handoff with no stdout output.

After the listener binds, an interactive TTY renders a stderr box titled `Click to connect` with `Open: <connect URL>` and `Or paste token manually: <token>`, then `➜ Listening on: http://127.0.0.1:<port>/` and `● Waiting for connection... (Press Ctrl+C to stop)`, with no raw stdout handoff; non-interactive runs print only the two-line `Connect URL:`/`Manual token:` handoff to stdout with no ANSI styling and no token on stderr. The connect URL is `<web-origin>/connect#token=<token>&port=<port>` using the selected port; the token appears on stderr only in the interactive TTY box when stderr is a TTY and never in structured logs, errors, or argv. Bind failures report to stderr and exit non-zero without a handoff. `--open` opens the bare hosted frontend origin without the token. `--help` prints usage and `--version` prints the package version; both exit 0 before config validation or consent. The cached active identity is exposed to the authenticated frontend at `GET /aws/identity` as `{ profile, account, arn, defaultRegion }` (`profile` is `null` for the default chain; `defaultRegion` is `CDK_DEFAULT_REGION`, then `AWS_REGION`, then `eu-west-2`); `GET /health` remains unauthenticated. Authenticated `POST /deployments` starts one asynchronous Deployment at a time, `GET /deployments/:id?afterSeq=N` returns the snapshot with its deletion state and only events after a non-negative integer cursor (at most the last 1000 redacted and 4 KiB-truncated events), `GET /deployments` lists recent summaries newest first with deletion state and omits deleted tombstones, and authenticated `DELETE /deployments/:id` starts asynchronous deletion of a terminal Deployment's own stack. The connector retains the last 20 finished non-deleted Deployments and up to 20 deleted tombstones independently, evicts the oldest first in each group, and never evicts the active Deployment or a Deployment with an active deletion; deleted tombstones stay readable by id until evicted, and all Deployment records are in memory only. A Deployment checks CloudFormation for the `CDKToolkit` stack in its target account and region before synthesis; if missing, it enters the `bootstrapping` phase, runs Toolkit bootstrap with the active profile and region, then continues deploying in the same Deployment, while bootstrap check or bootstrap failures mark the Deployment failed in the `bootstrapping` phase without deploying. During `deploying`, CloudFormation waits for the Instance creation-policy bootstrap-readiness signal with a 10-minute timeout; failure or timeout rolls back and deletes the failed Instance and ends the Deployment failed. `POST /deployments` does not accept `deploymentId` or `stackId`; the connector generates a lowercase-UUID `deploymentId`, injects it into infra config, and reports the generated `OpenCodeBazook-<deploymentId>` stack name as `stackId` on snapshots and summaries. Each Deployment creates its own stack, so a failed create/rollback stack shell remains for diagnostics and manual cleanup or connector deletion but does not block the next Deployment; existing manually deployed legacy `OpenCodeBazook` stacks are left untouched. Only one Deployment or deletion may be active per connector: `DELETE /deployments/:id` is allowed only for `succeeded` or `failed` Deployments not already deleting or deleted, uses the target region and profile stored internally for that Deployment (never exposed in snapshots, summaries, events, logs, or persisted state), polls CloudFormation until the stack is gone, records deletion state `none`, `deleting`, `deleted`, or `failed`, and allows retry after failure. While deletion runs, `POST /deployments` returns 409 `active_operation` and conflicting deletions return typed 409. Cancellation of an in-flight Deployment, persistent history/restart discovery, and SSE event streaming remain follow-up work. That snapshot carries non-secret `passwordReveal` state, and authenticated `POST /deployments/:id/password/reveal` returns a newly generated password once with `Cache-Control: no-store`; existing parameters are not revealed and SSM permission failures still let the Deployment succeed with reveal unavailable guidance. Auto-bootstrap requires standard CDK bootstrap permissions in the target account; see [deployment bootstrap](docs/runbook.md#deployment-bootstrap). The CLI version is derived from `apps/server/package.json`, and the Vite build externalizes every runtime dependency declared in that manifest while bundling the private contracts package. From the repository root, `pnpm test:bin:artifact` packs and scans the artifact without network access, and `pnpm test:bin` also installs the tarball and exercises the published bin.

| Setting                 | Default                                                   | Purpose                                                                                                                                                                                                             |
| ----------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CONNECTOR_WEB_ORIGIN`  | `http://localhost:3000`                                   | Hosted frontend origin used for the handoff URL, Origin allowlist, and CORS. Must be an exact absolute `http(s)` origin with no path, query, fragment, credentials, or wildcard.                                    |
| `CONNECTOR_DEV_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` when unset* | Comma-separated exact local development origins allowed in addition to `CONNECTOR_WEB_ORIGIN`. Set an empty value to disable dev origins; blank entries and wildcards are rejected. Same setting feeds the web CSP. |
| `PORT`                  | `48456`                                                   | Loopback connector port, an integer from `1` to `65535`.                                                                                                                                                            |
| `--port <n>`            | none (uses `PORT`, then `48456`)                          | CLI loopback connector port, an integer from `1` to `65535`. Accepts `--port <n>` or `--port=<n>` and takes precedence over `PORT`.                                                                                 |
| `--profile <name>`      | interactive prompt, then default credential chain         | AWS profile for startup auth and connector AWS access. Accepts `--profile <name>` or `--profile=<name>`; blank keeps `AWS_PROFILE`/`AWS_DEFAULT_PROFILE`; an explicit name such as `default` selects that profile.  |

\* The default dev origins apply only when `CONNECTOR_WEB_ORIGIN` is unset (local development). When `CONNECTOR_WEB_ORIGIN` is configured, only that hosted origin is allowlisted unless `CONNECTOR_DEV_ORIGINS` explicitly adds dev origins. Dev origins are exact configured origins, not arbitrary localhost ports. Invalid configuration fails startup with a `ConfigError`. See [Local connector CLI](docs/runbook.md#local-connector-cli) for details.

The hosted app shows the Connect gate at `/` while no Connector session exists and the authenticated Deployment list once connected. The gate presents connector status, retry attempts, the setup command with a package-manager selector and copy action, manual token and port override inputs, `/health` detection, and browser help. The authenticated shell header shows connector session details, Check connection, and Disconnect, with the Deployment list at `/`, the Deployment form at `/new`, and Deployment details at `/deployments/$id`; unauthenticated visits to `/new` or `/deployments/$id` redirect to `/` and render the Connect gate. Setup commands for `@opencode-bazook/server` map npm to `npx @opencode-bazook/server`, pnpm to `pnpm dlx @opencode-bazook/server`, yarn to `yarn dlx @opencode-bazook/server`, bun to `bunx @opencode-bazook/server`, nub to `nubx @opencode-bazook/server`, and vp to `vp dlx @opencode-bazook/server`; a non-default port appends `--port <port>`.

The CLI handoff link `/connect#token=<token>&port=<port>` validates and strips the fragment, then replaces the route with `/`. Manual token entry validates through the protected connector `describe` endpoint and only then saves credentials in memory and per-tab `sessionStorage`; no `localStorage` or cookies are used, and the raw token is not logged or kept in state. While disconnected, the app polls unauthenticated `GET /health` about every two seconds to show whether the connector is running, but a token is still required. Retryable stored or manual credentials retry about every two seconds with an attempt count and a Retry now action; losing the connector in the app returns to the Connect gate.

The Deployment list is the default authenticated screen, showing recent Deployments newest first with a derived user-facing progress label, stack and Deployment ids, creation time, and deletion state; row actions open details or delete an eligible Deployment, and New deployment opens `/new`. Deployment details shows the same progress label, live events, outputs or failure, one-time password reveal, and deletion state with Back to list and New deployment navigation. The web derives the label from `status` and `phase` (for example `Ready` for a succeeded Deployment regardless of retained final phase); raw `status` and `phase` remain Connector API fields. Delete is available only for terminal (`succeeded` or `failed`) Deployments whose deletion state is `none` or `failed`, from either the list row menu or details page, behind a typed confirmation dialog requiring `confirm` and warning that the backup bucket and backups, EBS snapshots, and Secrets parameter remain. A deleting row shows a live Deleting spinner/state; the list refreshes about every second while any deletion is active, removes the row on completion, and keeps a failed deletion row with its sanitized error for retry. Starting deletion from details refreshes the list and returns to `/`; deleted Deployments leave the list but remain readable by id while retained in in-memory history.

The connector's global HTTP security boundary binds loopback only, rejects mismatched Host and unknown Origin with typed 403, rejects malformed raw request targets before routing with typed 400 (`ConnectorInvalidRequest`, `kind: "malformed_target"`) when the target is not a single-slash path, contains `#`, `\`, or `;`, has empty, dot, or dot-dot segments, forbidden/control characters, or invalid percent-encoding after decoding, and rejects cross-site or same-site browser navigation requests (`Sec-Fetch-Mode: navigate` with `Sec-Fetch-Site: cross-site` or `same-site`) with typed 403 (`ConnectorForbidden`, `reason: "request_site_not_allowed"`). Allowed-origin CORS fetches and preflights and clients without fetch metadata remain allowed subject to Host, Origin, raw-target, and bearer checks. See [Architecture](docs/architecture.md#local-connector-http-security-boundary).

Planned future work, not implemented in this slice: a read-only account permission/eligibility preflight aside in the Deployment form. Following the read-only reachability model of KiroCrew Remote Crew account permission/eligibility checks, it would probe STS identity, EC2 network-resolver read access, CloudFormation stack read access, and SSM read access relevant to the Secrets parameter, and show non-blocking warnings with actionable guidance. Read-only reachability is not full permission verification because write, PassRole, and decrypt permissions cannot all be verified without writing; the first Deployment remains the real permission test and reports exact missing actions on `AccessDenied`. See [ADR 0005](docs/adr/0005-bootstrap-readiness-and-one-time-password-reveal.md).

## Update OpenCode

```bash
sudo /opt/opencode/bin/update.sh
sudo /opt/opencode/bin/update.sh 2.6.4
```

Without an argument, the script installs the latest release. The update restarts only `opencode.service`. Caddy or Tailscale keeps proxying the loopback server. Changing `opencodeVersion` in CDK context changes the rendered bootstrap and replaces the instance on the next deploy.

## Teardown

Delete a terminal Deployment from the Deployment list or details page (typed confirmation `confirm`), or call authenticated `DELETE /deployments/:id`; the connector starts asynchronous CloudFormation stack deletion for that Deployment's own stack. Deletion requires the Deployment to be `succeeded` or `failed`, uses the target region and profile stored internally for that Deployment, shows live Deleting status with retry after failure, removes the row from the list on completion, and locks the connector against new deployments or other deletions while it runs. Deleting a Deployment removes only stack-managed resources; the stack retains the private S3 backup bucket, which keeps billing until you delete it. DLM snapshots, SecureString parameters (`/opencode-bazook/<deploymentId>/secrets.env` and the Tailscale auth-key parameter), and Tailscale devices are also outside the stack lifecycle. A failed create/rollback stack shell remains for diagnostics and can be deleted from the connector as a failed Deployment or manually after collecting diagnostics.

Manual CLI destroy remains available:

```bash
pnpm --filter @opencode-bazook/infra run destroy --profile <profile> \
  -c deploymentId=<deploymentId>
```

Destroying `OpenCodeBazook-<deploymentId>` affects only that Deployment's stack; legacy `OpenCodeBazook` stacks are left untouched. See [teardown and redeploy](docs/runbook.md#teardown-and-redeploy) for deletion conflicts, snapshot retention, secret deletion, and bucket cleanup.

## Configuration

Override defaults with `-c key=value`. Every manual CDK command requires `deploymentId` as a lowercase UUID (`-c deploymentId=<uuid>`), which derives the stack name and default resource names; there is no legacy fallback. Common optional keys are `exposure`, `instanceType`, `subnetId`, `hostname`, `tailscaleHostname`, `tailscaleAccess`, `tailscaleHttpsPort`, and `tailscaleAuthKeyParameterName`. See the [configuration reference](docs/runbook.md#configuration-reference) for all keys, defaults, and validation. Removed legacy keys `bundleId`, `blueprintId`, and `availabilityZone` are ignored.

## Cost breakdown

Tailscale is billed separately. Costs vary by region and usage; check [EC2 pricing](https://aws.amazon.com/ec2/pricing/on-demand/), [EBS pricing](https://aws.amazon.com/ebs/pricing/), and [S3 pricing](https://aws.amazon.com/s3/pricing/).

| Resource          | Default configuration                   | Billing notes                                                                             |
| ----------------- | --------------------------------------- | ----------------------------------------------------------------------------------------- |
| EC2 instance      | `t3.medium`: 2 vCPU, 4 GiB RAM          | On-demand instance hours; changes with `instanceType`                                     |
| Root EBS volume   | 80 GiB encrypted gp3                    | Per GiB-month plus provisioned performance                                                |
| Elastic IP        | IGW placement only, one associated IPv4 | Public IPv4 address charges apply when allocated; released on destroy; NAT allocates none |
| S3 backup bucket  | Private retained bucket, `backups/*`    | Storage, requests, and lifecycle pruning                                                  |
| DLM EBS snapshots | Daily, `backupRetentionDays` default 30 | Incremental snapshot storage                                                              |
| Tailscale         | Serve or Funnel                         | Separate Tailscale plan billing                                                           |

Elastic IPs are allocated only for internet-gateway placement and are released on destroy; retained S3 buckets and DLM snapshots keep billing until cleaned up manually.

## Documentation

- [Runbook](docs/runbook.md)
- [Architecture](docs/architecture.md)
- [Glossary](GLOSSARY.md)
- [ADR 0002: OpenCodeBazook on EC2](docs/adr/0002-opencode-bazook-on-ec2.md)
- [ADR 0004: Existing-VPC network egress and NAT support](docs/adr/0004-existing-vpc-egress-and-nat.md)
- [ADR 0005: Bootstrap readiness gate and one-time password reveal](docs/adr/0005-bootstrap-readiness-and-one-time-password-reveal.md)
- [ADR 0006: One CloudFormation stack per Deployment](docs/adr/0006-one-stack-per-deployment.md)
