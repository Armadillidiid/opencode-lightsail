import { z } from "zod";
import {
  BUCKET_NAME_PATTERN,
  DEFAULTS,
  DNS_MODES,
  EXPOSURE_MODES,
  HOSTED_ZONE_ID_PATTERN,
  HOSTNAME_PATTERN,
  IMAGE_ID_PATTERN,
  INSTANCE_NAME_PATTERN,
  MAX_BACKUP_RETENTION_DAYS,
  OPENCODE_VERSION_PATTERN,
  TAILSCALE_ACCESS_MODES,
  TAILSCALE_AUTH_KEY_PARAMETER_NAME_PATTERN,
  TAILSCALE_HOSTNAME_PATTERN,
  TLS_MODES,
} from "./constants.ts";
import {
  backupRetentionError,
  invalidEnumValue,
  invalidValue,
  stringError,
  tailscaleHttpsPortError,
} from "./errors.ts";

const hostnameSchema = z
  .string({ error: stringError("hostname") })
  .regex(HOSTNAME_PATTERN, {
    error: invalidValue(
      "hostname",
      "must be a bare fully qualified domain name without a scheme",
    ),
  })
  .default(DEFAULTS.hostname);

const instanceNameSchema = z
  .string({ error: stringError("instanceName") })
  .regex(INSTANCE_NAME_PATTERN, {
    error: invalidValue(
      "instanceName",
      "must be lowercase letters, digits, or hyphens",
    ),
  })
  .default(DEFAULTS.instanceName);

const bundleIdSchema = z
  .string({ error: stringError("bundleId") })
  .regex(IMAGE_ID_PATTERN, {
    error: invalidValue("bundleId", "must look like medium_3_0"),
  })
  .default(DEFAULTS.bundleId);

const blueprintIdSchema = z
  .string({ error: stringError("blueprintId") })
  .regex(IMAGE_ID_PATTERN, {
    error: invalidValue("blueprintId", "must look like ubuntu_24_04"),
  })
  .default(DEFAULTS.blueprintId);

const availabilityZoneSchema = z
  .string({ error: stringError("availabilityZone") })
  .optional();

const opencodeVersionSchema = z
  .string({ error: stringError("opencodeVersion") })
  .regex(OPENCODE_VERSION_PATTERN, {
    error: invalidValue(
      "opencodeVersion",
      "must be a semantic version like 2.6.4",
    ),
  })
  .default(DEFAULTS.opencodeVersion);

const dnsModeSchema = z
  .enum(DNS_MODES, {
    error: invalidEnumValue("dnsMode", 'must be "manual" or "route53"'),
  })
  .default(DEFAULTS.dnsMode);

const tlsModeSchema = z
  .enum(TLS_MODES, {
    error: invalidEnumValue("tlsMode", 'must be "auto" or "http"'),
  })
  .default(DEFAULTS.tlsMode);

const hostedZoneIdSchema = z
  .string({ error: stringError("hostedZoneId") })
  .regex(HOSTED_ZONE_ID_PATTERN, {
    error: invalidValue(
      "hostedZoneId",
      "must be a Route 53 hosted zone ID like Z1234567890ABC",
    ),
  })
  .optional();

const recordNameSchema = z
  .string({ error: stringError("recordName") })
  .regex(HOSTNAME_PATTERN, {
    error: invalidValue(
      "recordName",
      "must be a bare fully qualified domain name without a scheme",
    ),
  })
  .optional();

const bucketNameSchema = z
  .string({ error: stringError("bucketName") })
  .regex(BUCKET_NAME_PATTERN, {
    error: invalidValue(
      "bucketName",
      "must be 3-63 lowercase letters, digits, or hyphens, start and end with a letter or digit",
    ),
  })
  .optional();

const backupRetentionDaysSchema = z
  .union(
    [
      z.int(),
      z
        .string()
        .regex(/^[0-9]+$/)
        .transform(Number),
    ],
    {
      error: backupRetentionError,
    },
  )
  .pipe(
    z
      .int({ error: backupRetentionError })
      .min(1, { error: backupRetentionError })
      .max(MAX_BACKUP_RETENTION_DAYS, { error: backupRetentionError }),
  )
  .default(DEFAULTS.backupRetentionDays);

const exposureSchema = z
  .enum(EXPOSURE_MODES, {
    error: invalidEnumValue("exposure", 'must be "caddy" or "tailscale"'),
  })
  .default(DEFAULTS.exposure);

const tailscaleHostnameSchema = z
  .string({ error: stringError("tailscaleHostname") })
  .regex(TAILSCALE_HOSTNAME_PATTERN, {
    error: invalidValue(
      "tailscaleHostname",
      "must be a Tailscale MagicDNS FQDN like box.tail1234.ts.net (lowercase single device label + tailnet suffix + .ts.net, without scheme or trailing dot)",
    ),
  })
  .optional();

const tailscaleAccessSchema = z
  .enum(TAILSCALE_ACCESS_MODES, {
    error: invalidEnumValue("tailscaleAccess", 'must be "serve" or "funnel"'),
  })
  .default(DEFAULTS.tailscaleAccess);

const tailscaleHttpsPortValueSchema = z.union(
  [z.literal(443), z.literal(8443), z.literal(10000)],
  { error: tailscaleHttpsPortError },
);

const tailscaleHttpsPortSchema = z
  .union(
    [
      z.int(),
      z
        .string()
        .regex(/^[0-9]+$/)
        .transform(Number),
    ],
    {
      error: tailscaleHttpsPortError,
    },
  )
  .pipe(tailscaleHttpsPortValueSchema)
  .default(DEFAULTS.tailscaleHttpsPort);

const tailscaleAuthKeyParameterNameSchema = z
  .string({ error: stringError("tailscaleAuthKeyParameterName") })
  .regex(TAILSCALE_AUTH_KEY_PARAMETER_NAME_PATTERN, {
    error: invalidValue(
      "tailscaleAuthKeyParameterName",
      "must be a valid Parameter Store parameter name/path (letters, digits, '.', '_', '-', '/', at most 1011 characters, with no empty, '.' or '..' segments)",
    ),
  })
  .optional();

/** Field schemas keyed by CDK context key. */
export const configFields = {
  hostname: hostnameSchema,
  instanceName: instanceNameSchema,
  bundleId: bundleIdSchema,
  blueprintId: blueprintIdSchema,
  availabilityZone: availabilityZoneSchema,
  opencodeVersion: opencodeVersionSchema,
  dnsMode: dnsModeSchema,
  hostedZoneId: hostedZoneIdSchema,
  tlsMode: tlsModeSchema,
  recordName: recordNameSchema,
  bucketName: bucketNameSchema,
  backupRetentionDays: backupRetentionDaysSchema,
  exposure: exposureSchema,
  tailscaleHostname: tailscaleHostnameSchema,
  tailscaleAccess: tailscaleAccessSchema,
  tailscaleHttpsPort: tailscaleHttpsPortSchema,
  tailscaleAuthKeyParameterName: tailscaleAuthKeyParameterNameSchema,
};
