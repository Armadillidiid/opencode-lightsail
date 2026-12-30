import { Schema, SchemaGetter } from "effect";
import { HttpApiSchema } from "effect/http-api";

const HostnamePattern =
  /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const InstanceNamePattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const InstanceTypePattern = /^[a-z][a-z0-9-]*\.[a-z0-9]+$/;
const SubnetIdPattern = /^subnet-[0-9a-f]{8,17}$/;
const HostedZoneIdPattern = /^Z[A-Z0-9]{1,31}$/;
const BucketNamePattern = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const OpenCodeVersionPattern =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/;
const TailscaleHostnamePattern =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ts\.net$/;
const TailscaleAuthKeyParameterNamePattern =
  /^(?=.{1,1011}$)\/?(?:(?!\.{1,2}(?:\/|$))[A-Za-z0-9_.-]+(?:\/(?!\.{1,2}(?:\/|$))[A-Za-z0-9_.-]+)*)$/;
export const RegionPattern = /^[a-z]{2}(?:-[a-z]+)+-\d+$/;

/** Shared deployment field schemas reused by the web form and API contract. */
export const DeploymentHostname = Schema.String.check(
  Schema.isPattern(HostnamePattern),
).annotate({ identifier: "Connector.DeploymentHostname" });
export const DeploymentHostedZoneId = Schema.String.check(
  Schema.isPattern(HostedZoneIdPattern),
).annotate({ identifier: "Connector.DeploymentHostedZoneId" });
export const DeploymentRegion = Schema.String.check(
  Schema.isPattern(RegionPattern),
).annotate({ identifier: "Connector.DeploymentRegion" });

const DigitStringPattern = /^[0-9]+$/;

const DigitStringToNumber = Schema.String.check(
  Schema.isPattern(DigitStringPattern),
).pipe(
  Schema.decodeTo(Schema.Number, {
    decode: SchemaGetter.transform((value) => Number(value)),
    encode: SchemaGetter.transform((value) => String(value)),
  }),
);

const BackupRetentionDaysSchema = Schema.Union([
  Schema.Int,
  DigitStringToNumber,
]).check(
  Schema.makeFilter((value) => value >= 1 && value <= 3650, {
    expected: "an integer from 1 to 3650",
  }),
);

const TailscaleHttpsPortValues = new Set([443, 8443, 10000]);

const TailscaleHttpsPortSchema = Schema.Union([
  Schema.Int,
  DigitStringToNumber,
]).check(
  Schema.makeFilter((value) => TailscaleHttpsPortValues.has(value), {
    expected: "443, 8443, or 10000",
  }),
);

export const DeploymentRequest = Schema.Struct({
  hostname: Schema.optional(DeploymentHostname),
  instanceName: Schema.optional(
    Schema.String.check(Schema.isPattern(InstanceNamePattern)),
  ),
  instanceType: Schema.optional(
    Schema.String.check(Schema.isPattern(InstanceTypePattern)),
  ),
  /**
   * Deprecated: ignored by the Deployment form; kept for compatibility.
   * Removal and always-latest OpenCode bootstrap behavior are future work.
   */
  opencodeVersion: Schema.optional(
    Schema.String.check(Schema.isPattern(OpenCodeVersionPattern)),
  ).annotate({
    deprecated: true,
    description:
      "Deprecated: ignored by the Deployment form; removal and always-latest OpenCode bootstrap behavior are future work.",
  }),
  dnsMode: Schema.optional(Schema.Literals(["manual", "route53"])),
  hostedZoneId: Schema.optional(DeploymentHostedZoneId),
  tlsMode: Schema.optional(Schema.Literals(["auto", "http"])),
  recordName: Schema.optional(DeploymentHostname),
  /**
   * Deprecated: ignored by the Deployment form; the bucket name is derived by
   * default. Removal is future work.
   */
  bucketName: Schema.optional(
    Schema.String.check(Schema.isPattern(BucketNamePattern)),
  ).annotate({
    deprecated: true,
    description:
      "Deprecated: ignored by the Deployment form; the bucket name is derived by default, and removal is future work.",
  }),
  /**
   * Deprecated: ignored by the Deployment form; the 30-day default applies.
   * Removal is future work.
   */
  backupRetentionDays: Schema.optional(BackupRetentionDaysSchema).annotate({
    deprecated: true,
    description:
      "Deprecated: ignored by the Deployment form; the 30-day default applies, and removal is future work.",
  }),
  exposure: Schema.optional(Schema.Literals(["caddy", "tailscale"])),
  tailscaleHostname: Schema.optional(
    Schema.String.check(Schema.isPattern(TailscaleHostnamePattern)),
  ),
  tailscaleAccess: Schema.optional(Schema.Literals(["serve", "funnel"])),
  tailscaleHttpsPort: Schema.optional(TailscaleHttpsPortSchema),
  tailscaleAuthKeyParameterName: Schema.optional(
    Schema.String.check(Schema.isPattern(TailscaleAuthKeyParameterNamePattern)),
  ),
  subnetId: Schema.optional(
    Schema.String.check(Schema.isPattern(SubnetIdPattern)),
  ),
  region: Schema.optional(DeploymentRegion),
}).annotate({ identifier: "Connector.DeploymentRequest" });
export interface DeploymentRequest extends Schema.Schema.Type<
  typeof DeploymentRequest
> {}

export const DeploymentStatus = Schema.Literals([
  "queued",
  "running",
  "succeeded",
  "failed",
]).annotate({ identifier: "Connector.DeploymentStatus" });
export type DeploymentStatus = typeof DeploymentStatus.Type;

export const DeploymentPhase = Schema.Literals([
  "queued",
  "bootstrapping",
  "synthesizing",
  "deploying",
  "finalizing",
]).annotate({ identifier: "Connector.DeploymentPhase" });
export type DeploymentPhase = typeof DeploymentPhase.Type;

export const DeploymentEventLevel = Schema.Literals([
  "info",
  "warn",
  "error",
]).annotate({ identifier: "Connector.DeploymentEventLevel" });
export type DeploymentEventLevel = typeof DeploymentEventLevel.Type;

export const DeploymentEvent = Schema.Struct({
  seq: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  timestamp: Schema.String,
  level: DeploymentEventLevel,
  message: Schema.String,
}).annotate({ identifier: "Connector.DeploymentEvent" });
export interface DeploymentEvent extends Schema.Schema.Type<
  typeof DeploymentEvent
> {}

export const DeploymentErrorKind = Schema.Literals([
  "bootstrap",
  "synth",
  "deploy",
  "outputs",
  "delete",
]).annotate({ identifier: "Connector.DeploymentErrorKind" });
export type DeploymentErrorKind = typeof DeploymentErrorKind.Type;

export const DeploymentError = Schema.Struct({
  message: Schema.String,
  kind: Schema.optional(DeploymentErrorKind),
}).annotate({ identifier: "Connector.DeploymentError" });
export interface DeploymentError extends Schema.Schema.Type<
  typeof DeploymentError
> {}

export const DeploymentDeletionState = Schema.Literals([
  "none",
  "deleting",
  "deleted",
  "failed",
]).annotate({ identifier: "Connector.DeploymentDeletionState" });
export type DeploymentDeletionState = typeof DeploymentDeletionState.Type;

export const DeploymentDeletion = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("none"),
    startedAt: Schema.Null,
    finishedAt: Schema.Null,
  }),
  Schema.Struct({
    state: Schema.Literal("deleting"),
    startedAt: Schema.String,
    finishedAt: Schema.Null,
  }),
  Schema.Struct({
    state: Schema.Literal("deleted"),
    startedAt: Schema.String,
    finishedAt: Schema.String,
  }),
  Schema.Struct({
    state: Schema.Literal("failed"),
    startedAt: Schema.String,
    finishedAt: Schema.String,
    error: DeploymentError,
  }),
]).annotate({ identifier: "Connector.DeploymentDeletion" });
export type DeploymentDeletion = Schema.Schema.Type<typeof DeploymentDeletion>;

export const DeploymentOutputs = Schema.Struct({
  PublicIp: Schema.String,
  BucketName: Schema.String,
  Hostname: Schema.String,
  InstanceName: Schema.String,
  OpenCodeUrl: Schema.String,
}).annotate({ identifier: "Connector.DeploymentOutputs" });
export interface DeploymentOutputs extends Schema.Schema.Type<
  typeof DeploymentOutputs
> {}

export const DeploymentCreated = Schema.Struct({
  id: Schema.String,
}).annotate({ identifier: "Connector.DeploymentCreated" });
export interface DeploymentCreated extends Schema.Schema.Type<
  typeof DeploymentCreated
> {}

export const PasswordRevealUnavailableReason = Schema.Literals([
  "not_succeeded",
  "existing_parameter",
  "permission_denied",
  "unavailable",
  "already_revealed",
]).annotate({ identifier: "Connector.PasswordRevealUnavailableReason" });
export type PasswordRevealUnavailableReason =
  typeof PasswordRevealUnavailableReason.Type;

export const DeploymentPasswordReveal = Schema.Union([
  Schema.Struct({
    available: Schema.Literal(true),
  }),
  Schema.Struct({
    available: Schema.Literal(false),
    reason: PasswordRevealUnavailableReason,
  }),
]).annotate({ identifier: "Connector.DeploymentPasswordReveal" });
export type DeploymentPasswordReveal = Schema.Schema.Type<
  typeof DeploymentPasswordReveal
>;

export const PasswordRevealPermissionGuidance =
  "Check operator AWS permissions for ssm:GetParameter on the Secrets parameter and decrypt with the default aws/ssm key. SSM and MOTD remain available for break-glass access.";

export const DeploymentPasswordRevealResponse = Schema.Struct({
  password: Schema.String,
}).annotate({ identifier: "Connector.DeploymentPasswordRevealResponse" });
export interface DeploymentPasswordRevealResponse extends Schema.Schema.Type<
  typeof DeploymentPasswordRevealResponse
> {}

export const RevealDeploymentPasswordSuccess = HttpApiSchema.WithHeaders(
  DeploymentPasswordRevealResponse,
  {
    "cache-control": Schema.Literal("no-store"),
  },
).annotate({ identifier: "Connector.RevealDeploymentPasswordSuccess" });
export interface RevealDeploymentPasswordSuccess extends Schema.Schema.Type<
  typeof RevealDeploymentPasswordSuccess
> {}

export const DeploymentSnapshot = Schema.Struct({
  id: Schema.String,
  stackId: Schema.String,
  status: DeploymentStatus,
  phase: DeploymentPhase,
  createdAt: Schema.String,
  startedAt: Schema.NullOr(Schema.String),
  finishedAt: Schema.NullOr(Schema.String),
  lastSeq: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  truncated: Schema.Boolean,
  events: Schema.Array(DeploymentEvent),
  outputs: Schema.optional(DeploymentOutputs),
  error: Schema.optional(DeploymentError),
  passwordReveal: DeploymentPasswordReveal,
  deletion: DeploymentDeletion,
}).annotate({ identifier: "Connector.DeploymentSnapshot" });
export interface DeploymentSnapshot extends Schema.Schema.Type<
  typeof DeploymentSnapshot
> {}

export const DeploymentQuery = Schema.Struct({
  afterSeq: Schema.optional(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
    ),
  ),
}).annotate({ identifier: "Connector.DeploymentQuery" });
export interface DeploymentQuery extends Schema.Schema.Type<
  typeof DeploymentQuery
> {}

export const DeploymentSummary = Schema.Struct({
  id: Schema.String,
  stackId: Schema.String,
  status: DeploymentStatus,
  phase: DeploymentPhase,
  createdAt: Schema.String,
  startedAt: Schema.NullOr(Schema.String),
  finishedAt: Schema.NullOr(Schema.String),
  lastSeq: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  truncated: Schema.Boolean,
  deletion: DeploymentDeletion,
}).annotate({ identifier: "Connector.DeploymentSummary" });
export interface DeploymentSummary extends Schema.Schema.Type<
  typeof DeploymentSummary
> {}
