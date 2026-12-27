# Glossary

## Instance

The single Lightsail server that hosts this deployment. There is one Instance per environment. Its public entry point depends on the Exposure mode: Caddy (default) on TCP 80/443, or Tailscale Serve/Funnel with only SSH TCP 22 open.

## Exposure mode

The `exposure` CDK context setting: `caddy` (default) or `tailscale`. It selects the public entry point, firewall ports, installed assets and MOTD, DNS/TLS rules, and whether stack outputs use the configured `hostname` or a Tailscale MagicDNS name. Changing it changes user data and replaces the Instance.

## Tailnet

A Tailscale private network and its tailnet policy (MagicDNS, HTTPS Certificates, `tagOwners`, ACLs, grants, and node attributes). Devices join with tagged auth keys. In Tailscale Serve mode, Tailnet grants/ACLs control which devices can reach `tag:opencode-lightsail`; Funnel is public regardless of Tailnet grants.

## Tailscale Serve

Tailscale's tailnet-only HTTPS proxy on an Instance (`tailscaleAccess=serve`, default under `exposure=tailscale`). `tailscale-setup.sh` registers `tailscale serve --https=<port> http://127.0.0.1:49374`, requiring MagicDNS, HTTPS Certificates, and the `tag:opencode-lightsail` tag. Traffic is reachable only from granted Tailnet devices and still requires OpenCode authentication; Serve does not integrate Tailscale identity into OpenCode.

## Tailscale Funnel

Tailscale's public HTTPS exposure (`tailscaleAccess=funnel`). It registers the same loopback OpenCode target with `tailscale funnel --https=<port>` and exposes it to anyone with the URL through Tailscale's public ingress over the Instance's outbound Tailscale connection; inbound Lightsail TCP remains 22 only. Funnel requires MagicDNS, HTTPS Certificates, admin/network-policy enablement, and the `funnel` node attribute, and is protected only by OpenCode authentication. Tailscale advises against Funnel for sensitive data.

## Auth key object

The operator-created Tailscale auth key (tagged `tag:opencode-lightsail`, preauthorized, non-ephemeral, single-use preferred with short expiry) stored in the private Backup bucket at `tailscale/<InstanceName>/auth-key` (full path `s3://<BucketName>/tailscale/<InstanceName>/auth-key`). The downloaded `tailscale-setup.sh` reads it only when enrollment or `--reauth` is needed, into root-only temporary files that are shredded on exit; it is never in CDK context, the template, user data, outputs, MOTD, `secrets.env`, or backups. It is not automatically deleted; rotate with `apply --reauth`, then delete the object and revoke the old key in the Tailscale admin console. Deleting the object does not deauthorize the enrolled device.

## Tailscale setup script object

The operator-rendered full `tailscale-setup.sh` stored in the private Backup bucket at `tailscale/<InstanceName>/tailscale-setup.sh` (full path `s3://<BucketName>/tailscale/<InstanceName>/tailscale-setup.sh`). User data installs only a small root-owned loader at `/opt/opencode/bin/tailscale-setup.sh`; every `apply`, `remove`, and `status` invocation downloads the object into a root-only temporary directory, verifies its SHA-256 against the deployment, passes arguments through, and deletes the temporary copy. It contains only public deployment configuration (no secrets), is rendered with `pnpm render:tailscale-setup` using the same CDK account, region, and context as the deploy, and is never cached. Missing or stale objects fail clearly with render/upload instructions; the object is not automatically deleted.

## Serve ownership state

The root-owned mode `0600` file `/opt/opencode/tailscale-serve.state` recording the one Serve/Funnel handler owned by this deployment (version, hostname, hostport, port, access, target `http://127.0.0.1:49374`). `apply` writes it only after verification; `remove` deletes it after turning off only that owned handler. The scripts never use `serve reset`, `funnel reset`, or `--reset`.

## Backup bucket

A private Lightsail bucket in the `OpenCodeLightsail` stack that stores `secrets.env`, database backups, and config archives, plus any optional Auth key object at `tailscale/<InstanceName>/auth-key` and the operator-managed Tailscale setup script object at `tailscale/<InstanceName>/tailscale-setup.sh`. It is retained when the stack is deleted. Deploying with an existing bucket requires importing it into the stack; replacing the Instance requires re-granting bucket access manually.

## OpenCode server

The long-running OpenCode process on the Instance. It owns sessions, configuration, provider credentials, and tool execution. It always binds to `127.0.0.1:49374`; Caddy or Tailscale Serve/Funnel reaches it over loopback.

## Workspace

The persistent directory on the Instance where repositories are cloned and agents run. Its canonical backup is the upstream git remotes; The stack does not back up the Workspace.

## Client

A local TUI or web browser connecting to the OpenCode server. Clients do not own sessions; the OpenCode server does.

## Provider credential

An API key or OAuth token used by the OpenCode server to call a model provider.
