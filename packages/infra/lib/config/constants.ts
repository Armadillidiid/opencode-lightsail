import { PROJECT, SHARED_DOMAIN } from "./environment.ts";

export const DNS_MODES = ["manual", "route53"] as const;
export const TLS_MODES = ["auto", "http"] as const;
export const EXPOSURE_MODES = ["caddy", "tailscale"] as const;
export const TAILSCALE_ACCESS_MODES = ["serve", "funnel"] as const;
export const TAILSCALE_HTTPS_PORTS = [443, 8443, 10000] as const;

export const MAX_BACKUP_RETENTION_DAYS = 3650;
export const AMI_SSM_PARAMETER =
  "/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id";

/** Context defaults; derived fields are filled in the schema transform. */
export const DEFAULTS = {
  hostname: `opencode.${SHARED_DOMAIN}`,
  instanceName: PROJECT,
  instanceType: "t3.medium",
  opencodeVersion: "2.6.4",
  dnsMode: "manual",
  tlsMode: "auto",
  backupRetentionDays: 30,
  exposure: "caddy",
  tailscaleAccess: "serve",
  tailscaleHttpsPort: 443,
} as const;

/** Exact CDK context keys read by loadConfig. */
export const CONFIG_CONTEXT_KEYS = [
  "deploymentId",
  "hostname",
  "instanceName",
  "instanceType",
  "opencodeVersion",
  "dnsMode",
  "hostedZoneId",
  "tlsMode",
  "recordName",
  "bucketName",
  "backupRetentionDays",
  "exposure",
  "tailscaleHostname",
  "tailscaleAccess",
  "tailscaleHttpsPort",
  "tailscaleAuthKeyParameterName",
  "subnetId",
] as const;

export const HOSTNAME_PATTERN =
  /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export const INSTANCE_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export const INSTANCE_TYPE_PATTERN = /^[a-z][a-z0-9-]*\.[a-z0-9]+$/;
export const DEPLOYMENT_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const SUBNET_ID_PATTERN = /^subnet-[0-9a-f]{8,17}$/;
export const HOSTED_ZONE_ID_PATTERN = /^Z[A-Z0-9]{1,31}$/;
export const BUCKET_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
export const OPENCODE_VERSION_PATTERN =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/;
export const TAILSCALE_HOSTNAME_PATTERN =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ts\.net$/;
export const TAILSCALE_NODE_TAG = "tag:opencode-bazook";
export const PARAMETER_STORE_PREFIX = "/opencode-bazook";
export const TAILSCALE_AUTH_KEY_PARAMETER_PREFIX = PARAMETER_STORE_PREFIX;
export const TAILSCALE_AUTH_KEY_PARAMETER_NAME_PATTERN =
  /^(?=.{1,1011}$)\/?(?:(?!\.{1,2}(?:\/|$))[A-Za-z0-9_.-]+(?:\/(?!\.{1,2}(?:\/|$))[A-Za-z0-9_.-]+)*)$/;
export const defaultTailscaleAuthKeyParameterName = (
  deploymentId: string,
): string =>
  `${TAILSCALE_AUTH_KEY_PARAMETER_PREFIX}/${deploymentId}/tailscale-auth-key`;
export const defaultSecretsParameterName = (deploymentId: string): string =>
  `${PARAMETER_STORE_PREFIX}/${deploymentId}/secrets.env`;
export const defaultBucketName = (deploymentId: string): string =>
  `${PROJECT}-${deploymentId}`;
export const defaultKeyPairName = (deploymentId: string): string =>
  `${PROJECT}-${deploymentId}-key`;
export const STACK_NAME_PREFIX = "OpenCodeBazook";
export const stackNameFor = (deploymentId: string): string =>
  `${STACK_NAME_PREFIX}-${deploymentId}`;
