# Glossary

## Instance

The single Lightsail server that hosts this deployment. There is one Instance per environment. Its public entry point depends on the Exposure mode: Caddy (default) on TCP 80/443, or Tailscale Serve/Funnel with only SSH TCP 22 open.

## Exposure mode

The `exposure` CDK context setting: `caddy` (default) or `tailscale`. It selects the public entry point, firewall ports, installed assets and MOTD, DNS/TLS rules, and whether stack outputs use the configured `hostname` or a Tailscale MagicDNS name. Changing it updates the Instance's `UserData` and `Networking.Ports` in place; CloudFormation does not replace the Instance or rerun bootstrap on that update. Existing rendered files, loader hash expectations, and firewall/service state remain until an operator syncs the newly rendered files and runs the loader, or intentionally replaces the Instance.

## Tailnet

A Tailscale private network and its tailnet policy (MagicDNS, HTTPS Certificates, `tagOwners`, ACLs, grants, and node attributes). Devices join with tagged auth keys. In Tailscale Serve mode, Tailnet grants/ACLs control which devices can reach `tag:opencode-lightsail`; Funnel is public regardless of Tailnet grants.

## Tailscale Serve

Tailscale's tailnet-only HTTPS proxy on an Instance (`tailscaleAccess=serve`, default under `exposure=tailscale`). `tailscale-setup.sh` registers `tailscale serve --https=<port> http://127.0.0.1:49374`, requiring MagicDNS, HTTPS Certificates, and the `tag:opencode-lightsail` tag. Traffic is reachable only from granted Tailnet devices and still requires OpenCode authentication; Serve does not integrate Tailscale identity into OpenCode.

## Tailscale Funnel

Tailscale's public HTTPS exposure (`tailscaleAccess=funnel`). It registers the same loopback OpenCode target with `tailscale funnel --https=<port>` and exposes it to anyone with the URL through Tailscale's public ingress over the Instance's outbound Tailscale connection; inbound Lightsail TCP remains 22 only. Funnel requires MagicDNS, HTTPS Certificates, admin/network-policy enablement, and the `funnel` node attribute, and is protected only by OpenCode authentication. Tailscale advises against Funnel for sensitive data.

## Tailscale auth key parameter

The operator-created Tailscale auth key (tagged `tag:opencode-lightsail`, preauthorized, non-ephemeral, single-use preferred with short expiry) stored as an operator-managed Parameter Store SecureString in the deployment account and region. Its name is public configuration: by default `/opencode-lightsail/<InstanceName>/tailscale-auth-key`, or an override from the optional `tailscaleAuthKeyParameterName` CDK context key (validated as a Parameter Store name/path). The secret value is never accepted through CDK context, the template, user data, environment, or the handler asset/config, and is never logged. The Tailscale deployment trigger reads the parameter with decryption during deployment; changing only the parameter value does not change the synthesized trigger fingerprint and therefore does not re-run the trigger.

## Auth key object

The temporary Tailscale auth key copy in the private Backup bucket at `tailscale/<InstanceName>/auth-key` (full path `s3://<BucketName>/tailscale/<InstanceName>/auth-key`). The Tailscale deployment trigger uploads it from the Tailscale auth key parameter during deployment, before uploading the Tailscale setup script object, and fails the deployment with an actionable message naming the parameter when the SecureString is missing or unreadable. The downloaded `tailscale-setup.sh` reads it only when enrollment or `--reauth` is needed, into root-only temporary files that are shredded on exit; it is never in CDK context, template, user data, outputs, MOTD, `secrets.env`, or backups. `tailscale-setup.sh` removes the bucket object only after enrollment succeeds and the node is verified Running with the expected identity, tag, hostname, and DNS; it leaves the object in place on failure, never touches Parameter Store, and never deletes the setup script object. Deleting the object does not deauthorize the enrolled device. Rotate with `apply --reauth` and revoke the old key in the Tailscale admin console; fresh deployments need no manual bucket upload.

## Tailscale setup script object

The full rendered `tailscale-setup.sh` stored in the private Backup bucket at `tailscale/<InstanceName>/tailscale-setup.sh` (full path `s3://<BucketName>/tailscale/<InstanceName>/tailscale-setup.sh`). Tailscale deployments render it at synthesis time and the Tailscale deployment trigger reads the auth-key parameter, creates an ephemeral Lightsail bucket access key with explicit S3 credentials, uploads the auth key object first and the exact setup script object second, and always deletes the ephemeral key in `finally`, after the Private Backup bucket exists; credential, upload, or post-upload cleanup failure fails the deployment, no `s3:PutObject` role permission or bucket policy is used, and no secret (including the ephemeral secret access key) is logged. The trigger re-runs when the handler, rendered script, public configuration, auth-key parameter name, or rendered UserData changes; changing only the Parameter Store value does not re-run it, and the next actual trigger reads the latest value. The standalone `pnpm render:tailscale-setup` command remains available for offline inspection; operators no longer render or upload this object manually. User data installs only a small root-owned loader at `/opt/opencode/bin/tailscale-setup.sh`; every `apply`, `remove`, and `status` invocation downloads the object into a root-only temporary directory, verifies its SHA-256 against the deployment, passes arguments through, and deletes the temporary copy. It contains only public deployment configuration (no secrets) and is never cached. The loader retries a missing object (404) for about five minutes (20×15s) while deployment primes it, then fails with clear render/upload instructions, and rejects stale or wrong-context objects on hash mismatch. Neither the trigger nor the setup script deletes the setup script object.

## Tailscale deployment trigger

The Tailscale-only CDK trigger (Lambda handler, 120-second Lambda/trigger timeout, least-privilege IAM role, and CDK trigger custom resource) that runs after the Backup bucket exists, reads the operator-managed SecureString auth key parameter with decryption first (failing fast before creating any bucket credential), creates an ephemeral Lightsail bucket access key, uploads the Auth key object first using that key's explicit S3 credentials, uploads the rendered Tailscale setup script object second, and always attempts to delete the ephemeral key in `finally`. Both S3 uploads use shared bounded exponential backoff with small jitter (about 42-second retry budget) for new-key `InvalidAccessKeyId` propagation and safe transient network/5xx errors, reusing the same key and failing immediately on non-retryable errors such as `AccessDenied`, `SignatureDoesNotMatch`, `NoSuchBucket`, and `PermanentRedirect`. Lightsail buckets do not support IAM-role or bucket-policy object writes, so the role has `ssm:GetParameter` only on the configured parameter ARN and `lightsail:CreateBucketAccessKey`/`lightsail:DeleteBucketAccessKey` only on the exact bucket ARN resolved via CloudFormation `BucketArn` (a UUID-suffixed ARN, not the bucket name); it has no `s3:PutObject` permission and no bucket policy. If cleanup fails after a successful upload, deployment fails with a manual delete command because Lightsail buckets allow at most two access keys; if cleanup fails after an upload failure, the upload error is preserved and cleanup is logged. The secret access key is never logged or returned; only safe metadata such as bucket name and access key ID is logged. It has no `kms:Decrypt` statement and no customer-managed KMS key resource is created; the default AWS-managed `aws/ssm` key handles SecureString decryption through `GetParameter` for IAM principals in the account. Its packaged Node.js 26 Lambda asset contains only plain ESM JavaScript and JSON: generated `handler.mjs` (types stripped at synthesis from the checked-in erasable TypeScript handler source), the checked-in ESM entry wrapper copied as `index.mjs`, and generated `config.json`, with no `.ts` files; the wrapper reads sibling `config.json`, resolves the runtime `@aws-sdk/client-s3`, `@aws-sdk/client-ssm`, and `@aws-sdk/client-lightsail` modules from runtime `NODE_PATH` via `createRequire`, and imports `./handler.mjs`; `strip` mode fails synthesis fast on non-erasable TypeScript; `config.json` carries a fingerprint of the rendered setup script, rendered user data, and resolved config (including the public parameter name) so handler, setup-script, public-config, parameter-name, or rendered-UserData changes produce a new asset hash/version and re-execute the upload; each run uploads the current Parameter Store value and matching script, changing only the Parameter Store value does not re-run the trigger, and unrelated Caddy deployments synthesize no trigger, Lambda, IAM role, SSM resource, KMS resource, or custom resource. On failure the trigger fails the stack deployment with an actionable message naming the missing or unreadable parameter or access-key cleanup step, without logging key material or the ephemeral secret access key. Fresh Tailscale deployments no longer need a manual bucket upload or SSH apply step.

## Serve ownership state

The root-owned mode `0600` file `/opt/opencode/tailscale-serve.state` recording the one Serve/Funnel handler owned by this deployment (version, hostname, hostport, port, access, target `http://127.0.0.1:49374`). `apply` writes it only after verification; `remove` deletes it after turning off only that owned handler. The scripts never use `serve reset`, `funnel reset`, or `--reset`.

## Backup bucket

A private Lightsail bucket in the `OpenCodeLightsail` stack that stores `secrets.env`, database backups, and config archives, plus the deployment-uploaded Auth key object at `tailscale/<InstanceName>/auth-key` (removed automatically after verified enrollment) and the deployment-uploaded Tailscale setup script object at `tailscale/<InstanceName>/tailscale-setup.sh` (never automatically deleted). It is retained when the stack is deleted. Deploying with an existing bucket requires importing it into the stack; replacing the Instance requires re-granting bucket access manually.

## OpenCode server

The long-running OpenCode process on the Instance. It owns sessions, configuration, provider credentials, and tool execution. It always binds to `127.0.0.1:49374`; Caddy or Tailscale Serve/Funnel reaches it over loopback.

## Workspace

The persistent directory on the Instance where repositories are cloned and agents run. Its canonical backup is the upstream git remotes; The stack does not back up the Workspace.

## Client

A local TUI or web browser connecting to the OpenCode server. Clients do not own sessions; the OpenCode server does.

## Provider credential

An API key or OAuth token used by the OpenCode server to call a model provider.
