# Glossary

## Instance

The single Lightsail server that hosts this deployment. There is one Instance per environment. Its public entry point depends on the Exposure mode. Caddy, the default, uses TCP 80 and 443. Tailscale Serve and Funnel open only SSH TCP 22.

## Exposure mode

The `exposure` CDK context setting. It is `caddy` by default, or `tailscale`. It selects the public entry point, firewall ports, installed assets, MOTD, DNS rules, TLS rules, and whether stack outputs use the configured `hostname` or a Tailscale MagicDNS name.

Changing `exposure` updates the Instance `UserData` and `Networking.Ports` in place. CloudFormation does not replace the Instance or rerun bootstrap on that update. The rendered files, loader hash expectations, firewall state, and service state stay as they were until an operator syncs the newly rendered files and runs the loader, or replaces the Instance.

## Tailnet

A Tailscale private network and its tailnet policy. The policy covers MagicDNS, HTTPS Certificates, `tagOwners`, ACLs, grants, and node attributes. Devices join with tagged auth keys. In Tailscale Serve mode, tailnet grants and ACLs control which devices can reach `tag:opencode-lightsail`. Funnel is public and ignores tailnet grants.

## Tailscale Serve

The tailnet-only HTTPS proxy from Tailscale, used when `tailscaleAccess=serve`. This is the default under `exposure=tailscale`. The setup script registers `tailscale serve --https=<port> http://127.0.0.1:49374`. Serve requires MagicDNS, HTTPS Certificates, and the `tag:opencode-lightsail` tag.

Only granted tailnet devices can reach the endpoint, and OpenCode authentication is still required. Serve does not pass Tailscale identity into OpenCode.

## Tailscale Funnel

The public HTTPS exposure from Tailscale, used when `tailscaleAccess=funnel`. It registers the same loopback OpenCode target with `tailscale funnel --https=<port>`. Anyone with the URL can reach it through Tailscale public ingress over the Instance outbound Tailscale connection. Inbound Lightsail TCP remains 22 only.

Funnel requires MagicDNS, HTTPS Certificates, admin or network policy enablement, and the `funnel` node attribute. OpenCode authentication is the only protection. Tailscale advises against Funnel for sensitive data.

## Tailscale auth key parameter

The operator-created Tailscale auth key. The key is tagged `tag:opencode-lightsail`, preauthorized, and non-ephemeral. Prefer a single-use key with a short expiry. Store the key in an operator-managed Parameter Store SecureString in the deployment account and region.

The parameter name is public configuration. The default is `/opencode-lightsail/<InstanceName>/tailscale-auth-key`. Override it with the optional `tailscaleAuthKeyParameterName` CDK context key, which is validated as a Parameter Store name or path.

The secret value is never accepted through CDK context, the template, user data, environment, or the handler asset and config. It is never logged. The Tailscale deployment trigger reads the parameter with decryption during deployment. Changing only the parameter value does not change the synthesized trigger fingerprint, so the trigger does not rerun.

## Auth key object

The temporary Tailscale auth key copy in the private Backup bucket. The object key is `tailscale/<InstanceName>/auth-key`, or `s3://<BucketName>/tailscale/<InstanceName>/auth-key` in full.

The Tailscale deployment trigger uploads it from the Tailscale auth key parameter during deployment, before the Tailscale setup script object. If the SecureString is missing or unreadable, deployment fails with an actionable message naming the parameter.

The downloaded `tailscale-setup.sh` reads the object only when enrollment or `--reauth` is needed. It writes to root-only temporary files and shreds them on exit. The key never enters CDK context, the template, user data, outputs, MOTD, `secrets.env`, or backups.

`tailscale-setup.sh` removes the bucket object only after enrollment succeeds and the node is verified Running with the expected identity, tag, hostname, and DNS. It leaves the object in place on failure. It never touches Parameter Store and never deletes the setup script object. Deleting the object does not deauthorize the enrolled device.

Rotate the key with `apply --reauth` and revoke the old key in the Tailscale admin console. Fresh deployments need no manual bucket upload.

## Tailscale setup script object

The full rendered `tailscale-setup.sh` in the private Backup bucket. The object key is `tailscale/<InstanceName>/tailscale-setup.sh`, or `s3://<BucketName>/tailscale/<InstanceName>/tailscale-setup.sh` in full.

The stack renders the script at synthesis time. After the private Backup bucket exists, the Tailscale deployment trigger reads the auth-key parameter, creates an ephemeral Lightsail bucket access key with explicit S3 credentials, uploads the auth key object first, then uploads the exact setup script object. It always deletes the ephemeral key in `finally`. Credential failure, upload failure, or post-upload cleanup failure fails the deployment. No `s3:PutObject` role permission, bucket policy, or logged secret is used.

The trigger reruns when the handler, rendered script, public configuration, auth key parameter name, or rendered UserData changes. Changing only the Parameter Store value does not rerun it. The next actual trigger reads the latest value. The standalone `pnpm render:tailscale-setup` command remains available for offline inspection. Operators no longer render or upload this object manually.

User data installs only a small root-owned loader at `/opt/opencode/bin/tailscale-setup.sh`. On every `apply`, `remove`, and `status` invocation, the loader downloads the object into a root-only temporary directory, verifies its SHA-256 against the deployment, passes arguments through, and deletes the temporary copy. The loader never caches the script. The script contains only public deployment configuration, with no secrets.

The loader retries a missing object with HTTP 404 for about five minutes, with 20 attempts at 15-second intervals, while deployment primes it. It then fails with render and upload instructions. A stale or wrong-context object fails on hash mismatch. Neither the trigger nor the setup script deletes the setup script object.

## Tailscale deployment trigger

The Tailscale-only CDK trigger that runs after the Backup bucket exists. It contains a Lambda handler, an IAM role, and a CDK trigger custom resource. The Lambda and trigger timeouts are 120 seconds.

The trigger reads the operator-managed SecureString auth key parameter with decryption first. A missing or unreadable parameter fails fast before the trigger creates any bucket credential. The trigger creates an ephemeral Lightsail bucket access key, uploads the Auth key object first with that key's explicit S3 credentials, uploads the rendered Tailscale setup script object second, and always attempts to delete the ephemeral key in `finally`.

Both S3 uploads share bounded exponential backoff with small jitter and about 42 seconds of total retry budget. Retry covers new-key `InvalidAccessKeyId` propagation and safe transient network and 5xx errors. The trigger reuses the same key and fails immediately on non-retryable errors such as `AccessDenied`, `SignatureDoesNotMatch`, `NoSuchBucket`, and `PermanentRedirect`.

Lightsail buckets do not support IAM-role or bucket-policy object writes. The role therefore has `ssm:GetParameter` only on the configured parameter ARN and `lightsail:CreateBucketAccessKey` and `lightsail:DeleteBucketAccessKey` only on the exact bucket ARN. CloudFormation resolves that ARN from `BucketArn`. It ends in a bucket UUID, not the bucket name. The role has no `s3:PutObject` permission and there is no bucket policy.

If cleanup fails after a successful upload, deployment fails with a manual delete command because Lightsail buckets allow at most two access keys. If cleanup fails after an upload failure, the upload error is preserved and cleanup is logged. The trigger never logs or returns the secret access key. It logs only safe metadata such as the bucket name and access key ID.

The trigger has no `kms:Decrypt` statement, and the stack creates no customer-managed KMS key resource. The default AWS-managed `aws/ssm` key handles SecureString decryption through `GetParameter` for IAM principals in the account.

The packaged Node.js 26 Lambda asset contains only plain ESM JavaScript and JSON. It has generated `handler.mjs`, with types stripped at synthesis from the checked-in erasable TypeScript handler source, the checked-in ESM entry wrapper copied as `index.mjs`, and generated `config.json`. The asset has no `.ts` files. The wrapper reads sibling `config.json`, resolves the runtime `@aws-sdk/client-s3`, `@aws-sdk/client-ssm`, and `@aws-sdk/client-lightsail` modules from runtime `NODE_PATH` with `createRequire`, and imports `./handler.mjs`. `strip` mode fails synthesis fast on non-erasable TypeScript.

The generated `config.json` holds a fingerprint of the rendered setup script, rendered user data, and resolved config, including the public parameter name. Handler, setup script, public config, parameter name, or rendered UserData changes produce a new asset hash and version and rerun the upload. Each run uploads the current Parameter Store value and matching script. Changing only the Parameter Store value does not rerun the trigger. Caddy deployments synthesize no trigger, Lambda, IAM role, SSM resource, KMS resource, or custom resource.

On failure, the trigger fails the stack deployment with an actionable message. The message names the missing or unreadable parameter or the access key cleanup step. The trigger logs no key material or ephemeral secret access key. Fresh Tailscale deployments no longer need a manual bucket upload or SSH apply step.

## Serve ownership state

The root-owned file `/opt/opencode/tailscale-serve.state`, with mode `0600`. It records the one Serve or Funnel handler owned by this deployment. The record holds version, hostname, hostport, port, access, and target `http://127.0.0.1:49374`.

`apply` writes the file only after verification. `remove` deletes it after turning off only that owned handler. The scripts never use `serve reset`, `funnel reset`, or `--reset`.

## Backup bucket

A private Lightsail bucket in the `OpenCodeLightsail` stack. It stores `secrets.env`, database backups, and config archives. It also holds the deployment-uploaded Auth key object at `tailscale/<InstanceName>/auth-key`, which is removed after verified enrollment, and the deployment-uploaded Tailscale setup script object at `tailscale/<InstanceName>/tailscale-setup.sh`, which is never automatically deleted.

The stack retains the bucket when the stack is deleted. Deploying with an existing bucket requires importing it into the stack. Replacing the Instance requires regranting bucket access manually.

## OpenCode server

The long-running OpenCode process on the Instance. It owns sessions, configuration, provider credentials, and tool execution. It always binds to `127.0.0.1:49374`. Caddy or Tailscale Serve or Funnel reaches it over loopback.

## Workspace

The persistent directory on the Instance where repositories are cloned and agents run. Its canonical backup is the upstream git remotes. The stack does not back up the Workspace.

## Client

A local TUI or web browser connecting to the OpenCode server. Clients do not own sessions. The OpenCode server does.

## Provider credential

An API key or OAuth token used by the OpenCode server to call a model provider.
