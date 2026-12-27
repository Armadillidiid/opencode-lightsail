import { z } from "zod";
import {
  BUCKET_NAME_PATTERN,
  defaultTailscaleAuthKeyParameterName,
  tailscaleAuthKeyObject,
  tailscaleSetupScriptObject,
} from "./constants.ts";
import { PROJECT, deploymentEnvironmentSchema } from "./environment.ts";
import { configFields } from "./fields.ts";
import type { DnsConfig, ResolvedConfig, TailscaleConfig } from "./types.ts";

/**
 * Context schema and resolved configuration contract.
 *
 * Defaults apply only when a context value is missing (undefined). Optional
 * values are undefined when missing; empty strings and null are rejected.
 * backupRetentionDays defaults to 30 and accepts an integer or all-digit string
 * in 1..MAX_BACKUP_RETENTION_DAYS. Invalid values throw context-keyed errors
 * through loadConfig.
 *
 * Exposure defaults to caddy; tailscale resolves to an object with hostname,
 * access (serve/funnel), httpsPort (443/8443/10000), authKeyParameterName,
 * and per-instance authKeyObject and setupScriptObject. Tailscale requires
 * tailscaleHostname, and rejects route53 DNS and tlsMode=http. Under caddy,
 * valid tailscale fields are accepted and ignored while tailscaleAccess=funnel
 * is rejected; resolved tailscale is explicitly undefined. The auth key
 * parameter name is public config only; the Parameter Store value is never
 * read at synthesis time.
 *
 * Derivation: account and region come from the parsed CDK environment.
 * availabilityZone defaults to `<region>a` and is validated against the
 * resolved region. dns normalizes to { mode: "manual" } outside route53 mode
 * even when DNS context is supplied (it is still validated); route53 requires
 * hostedZoneId. recordName defaults to hostname and is validated in every mode.
 * bucketName defaults to `${PROJECT}-${account}`, independent of the disposable
 * runtime instanceName, and the resolved name is validated even when derived.
 * The bucket is provisioned outside this stack and survives stack replacement.
 */
const deriveBucketName = (
  account: string,
  override: string | undefined,
): string => override ?? `${PROJECT}-${account}`;

const availabilityZonePattern = (region: string): RegExp =>
  new RegExp(`^${region.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[a-z]$`);

/** Validates CDK context and the deployment environment, then derives resolved config. */
export const configSchema = z
  .object({
    ...configFields,
    environment: deploymentEnvironmentSchema,
  })
  .superRefine((value, ctx) => {
    if (ctx.issues.length > 0) return;

    if (value.dnsMode === "route53" && value.hostedZoneId === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["hostedZoneId"],
        message: 'Context "hostedZoneId" is required when dnsMode is "route53"',
      });
    }

    const availabilityZone =
      value.availabilityZone ?? `${value.environment.region}a`;
    if (
      !availabilityZonePattern(value.environment.region).test(availabilityZone)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["availabilityZone"],
        message: `Context "availabilityZone" must be an availability zone in ${value.environment.region}`,
      });
    }

    if (
      value.exposure === "tailscale" &&
      value.tailscaleHostname === undefined
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["tailscaleHostname"],
        message:
          'Context "tailscaleHostname" is required when exposure is "tailscale"',
      });
    }

    if (value.exposure === "caddy" && value.tailscaleAccess === "funnel") {
      ctx.addIssue({
        code: "custom",
        path: ["tailscaleAccess"],
        message:
          'Context "tailscaleAccess" must be "serve" when exposure is "caddy"',
      });
    }

    if (value.exposure === "tailscale" && value.dnsMode === "route53") {
      ctx.addIssue({
        code: "custom",
        path: ["dnsMode"],
        message:
          'Context "dnsMode" must be "manual" when exposure is "tailscale"; tailnet exposure creates no Route 53 record',
      });
    }

    if (value.exposure === "tailscale" && value.tlsMode === "http") {
      ctx.addIssue({
        code: "custom",
        path: ["tlsMode"],
        message:
          'Context "tlsMode": "http" is only supported when exposure is "caddy"',
      });
    }

    if (value.bucketName !== undefined) return;
    const bucketName = deriveBucketName(value.environment.account, undefined);
    if (!BUCKET_NAME_PATTERN.test(bucketName)) {
      ctx.addIssue({
        code: "custom",
        path: ["bucketName"],
        message: `Context "bucketName": resolved bucketName "${bucketName}" must be 3-63 lowercase letters, digits, or hyphens, start and end with a letter or digit; configure bucketName`,
      });
    }
  })
  .transform((value): ResolvedConfig => {
    const dns: DnsConfig =
      value.dnsMode === "route53" && value.hostedZoneId !== undefined
        ? { mode: "route53", hostedZoneId: value.hostedZoneId }
        : { mode: "manual" };

    const tailscale: TailscaleConfig | undefined =
      value.exposure === "tailscale" && value.tailscaleHostname !== undefined
        ? {
            hostname: value.tailscaleHostname,
            access: value.tailscaleAccess,
            httpsPort: value.tailscaleHttpsPort,
            authKeyParameterName:
              value.tailscaleAuthKeyParameterName ??
              defaultTailscaleAuthKeyParameterName(value.instanceName),
            authKeyObject: tailscaleAuthKeyObject(value.instanceName),
            setupScriptObject: tailscaleSetupScriptObject(value.instanceName),
          }
        : undefined;

    return {
      hostname: value.hostname,
      instanceName: value.instanceName,
      bundleId: value.bundleId,
      blueprintId: value.blueprintId,
      availabilityZone:
        value.availabilityZone ?? `${value.environment.region}a`,
      opencodeVersion: value.opencodeVersion,
      region: value.environment.region,
      dns,
      tlsMode: value.tlsMode,
      recordName: value.recordName ?? value.hostname,
      bucketName: deriveBucketName(value.environment.account, value.bucketName),
      backupRetentionDays: value.backupRetentionDays,
      exposure: value.exposure,
      tailscale,
    };
  });
