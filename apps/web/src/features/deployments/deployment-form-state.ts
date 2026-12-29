import {
  DeploymentRequest as DeploymentRequestSchema,
  DeploymentStackId,
  HostedZoneIdSchema,
  HostnameSchema,
  RegionSchema,
  type DeploymentRequest,
} from "@opencode-bazook/contracts";
import { Result, Schema, SchemaIssue } from "effect";
import { DefaultInstanceType } from "./deployment-presets.ts";

export const DeploymentSteps = ["size", "access", "region", "review"] as const;
export type DeploymentStep = (typeof DeploymentSteps)[number];

export const AccessModes = ["http", "domain"] as const;
export type AccessMode = (typeof AccessModes)[number];
export type DnsMode = "manual" | "route53";

export type DeploymentFormField =
  | "instanceType"
  | "exposure"
  | "tlsMode"
  | "hostname"
  | "dnsMode"
  | "hostedZoneId"
  | "region";

export interface DeploymentFieldError {
  readonly field: DeploymentFormField;
  readonly message: string;
}

export interface DeploymentFormState {
  readonly step: DeploymentStep;
  readonly instanceType: string;
  readonly exposure: "caddy";
  readonly tlsMode: "http" | "auto";
  readonly hostname: string;
  readonly dnsMode: DnsMode;
  readonly hostedZoneId: string;
  readonly region: string;
}

export const initialDeploymentFormState: DeploymentFormState = {
  step: "size",
  instanceType: DefaultInstanceType,
  exposure: "caddy",
  tlsMode: "http",
  hostname: "",
  dnsMode: "manual",
  hostedZoneId: "",
  region: "",
};

const isHostname = Schema.is(HostnameSchema);
const isHostedZoneId = Schema.is(HostedZoneIdSchema);
const isRegion = Schema.is(RegionSchema);

const trimmedHostname = (state: DeploymentFormState): string =>
  state.hostname.trim();
const trimmedHostedZoneId = (state: DeploymentFormState): string =>
  state.hostedZoneId.trim();
const trimmedRegion = (state: DeploymentFormState): string =>
  state.region.trim();

export const selectInstanceType = (
  state: DeploymentFormState,
  instanceType: string,
): DeploymentFormState => ({
  ...state,
  instanceType,
});

export const accessModeOf = (state: DeploymentFormState): AccessMode =>
  state.tlsMode === "auto" ? "domain" : "http";

export const selectAccessMode = (
  state: DeploymentFormState,
  accessMode: AccessMode,
): DeploymentFormState => ({
  ...state,
  tlsMode: accessMode === "domain" ? "auto" : "http",
});

export const setAccessHostname = (
  state: DeploymentFormState,
  hostname: string,
): DeploymentFormState => ({
  ...state,
  hostname,
});

export const setAccessDnsMode = (
  state: DeploymentFormState,
  dnsMode: DnsMode,
): DeploymentFormState => ({
  ...state,
  dnsMode,
});

export const setAccessHostedZoneId = (
  state: DeploymentFormState,
  hostedZoneId: string,
): DeploymentFormState => ({
  ...state,
  hostedZoneId,
});

export const setDeploymentRegion = (
  state: DeploymentFormState,
  region: string,
): DeploymentFormState => ({
  ...state,
  region,
});

export const fieldErrorFor = (
  errors: readonly DeploymentFieldError[],
  field: DeploymentFormField,
): string | undefined => errors.find((error) => error.field === field)?.message;

export const validateAccessFields = (
  state: DeploymentFormState,
): readonly DeploymentFieldError[] => {
  if (state.tlsMode === "http") {
    return [];
  }
  const errors: DeploymentFieldError[] = [];
  const hostname = trimmedHostname(state);
  if (hostname === "") {
    errors.push({
      field: "hostname",
      message:
        "Enter a hostname for Caddy Domain, such as opencode.example.com.",
    });
  } else if (!isHostname(hostname)) {
    errors.push({
      field: "hostname",
      message:
        "Use a bare lowercase hostname without a scheme, such as opencode.example.com.",
    });
  }
  if (state.dnsMode === "route53") {
    const hostedZoneId = trimmedHostedZoneId(state);
    if (hostedZoneId === "") {
      errors.push({
        field: "hostedZoneId",
        message: "Enter a Route 53 hosted zone ID, such as Z1234567890ABC.",
      });
    } else if (!isHostedZoneId(hostedZoneId)) {
      errors.push({
        field: "hostedZoneId",
        message: "Use a Route 53 hosted zone ID like Z1234567890ABC.",
      });
    }
  }
  return errors;
};

export const validateRegionFields = (
  state: DeploymentFormState,
): readonly DeploymentFieldError[] => {
  const region = trimmedRegion(state);
  if (region === "" || isRegion(region)) {
    return [];
  }
  return [
    {
      field: "region",
      message:
        "Use an AWS region code such as us-east-1 (lowercase letters, hyphens, and a trailing number).",
    },
  ];
};

export type DeploymentRegionMode = "default" | "override";

export interface DeploymentRegionSummary {
  readonly mode: DeploymentRegionMode;
  readonly heading: string;
  readonly region?: string;
}

export const summarizeDeploymentRegion = (
  state: DeploymentFormState,
  defaultRegion?: string,
): DeploymentRegionSummary => {
  const region = trimmedRegion(state);
  if (region === "") {
    return {
      mode: "default",
      heading: "Account default",
      ...(defaultRegion === undefined ? {} : { region: defaultRegion }),
    };
  }
  return {
    mode: "override",
    heading: "Explicit override",
    region,
  };
};

export interface DeploymentAccessSummary {
  readonly mode: AccessMode;
  readonly heading: string;
  readonly exposure: "caddy";
  readonly tlsMode: "http" | "auto";
  readonly hostname?: string;
  readonly dnsMode?: DnsMode;
  readonly hostedZoneId?: string;
}

export const summarizeDeploymentAccess = (
  state: DeploymentFormState,
): DeploymentAccessSummary => {
  if (state.tlsMode === "http") {
    return {
      mode: "http",
      heading: "Caddy HTTP",
      exposure: state.exposure,
      tlsMode: "http",
    };
  }
  const hostname = trimmedHostname(state);
  if (state.dnsMode === "route53") {
    return {
      mode: "domain",
      heading: "Caddy Domain",
      exposure: state.exposure,
      tlsMode: "auto",
      hostname,
      dnsMode: "route53",
      hostedZoneId: trimmedHostedZoneId(state),
    };
  }
  return {
    mode: "domain",
    heading: "Caddy Domain",
    exposure: state.exposure,
    tlsMode: "auto",
    hostname,
    dnsMode: "manual",
  };
};

type DeploymentRequestInput = Readonly<Record<string, unknown>>;

const decodeDeploymentRequest = (input: DeploymentRequestInput) =>
  Schema.decodeUnknownResult(DeploymentRequestSchema, {
    onExcessProperty: "error",
  })(input);

const accessRequestInput = (
  state: DeploymentFormState,
): DeploymentRequestInput => {
  if (state.tlsMode === "http") {
    return { exposure: state.exposure, tlsMode: state.tlsMode };
  }
  return {
    exposure: state.exposure,
    tlsMode: state.tlsMode,
    hostname: trimmedHostname(state),
    dnsMode: state.dnsMode,
    ...(state.dnsMode === "route53"
      ? { hostedZoneId: trimmedHostedZoneId(state) }
      : {}),
  };
};

const regionRequestInput = (
  state: DeploymentFormState,
): DeploymentRequestInput => {
  const region = trimmedRegion(state);
  return region === "" ? {} : { region };
};

const deploymentRequestInput = (
  state: DeploymentFormState,
): DeploymentRequestInput => ({
  instanceType: state.instanceType,
  ...accessRequestInput(state),
  ...regionRequestInput(state),
  stackId: DeploymentStackId,
});

const stepRequestInput = (
  state: DeploymentFormState,
  step: DeploymentStep,
): DeploymentRequestInput => {
  switch (step) {
    case "size":
      return { instanceType: state.instanceType };
    case "access":
      return accessRequestInput(state);
    case "region":
      return regionRequestInput(state);
    case "review":
      return deploymentRequestInput(state);
  }
};

const fieldErrorsForStep = (
  state: DeploymentFormState,
  step: DeploymentStep,
): readonly DeploymentFieldError[] => {
  const errors: DeploymentFieldError[] = [];
  if (step === "access" || step === "review") {
    errors.push(...validateAccessFields(state));
  }
  if (step === "region" || step === "review") {
    errors.push(...validateRegionFields(state));
  }
  return errors;
};

const DeploymentFormFields: ReadonlySet<string> = new Set<DeploymentFormField>([
  "instanceType",
  "exposure",
  "tlsMode",
  "hostname",
  "dnsMode",
  "hostedZoneId",
  "region",
]);

const isDeploymentFormField = (
  value: PropertyKey | undefined,
): value is DeploymentFormField =>
  typeof value === "string" && DeploymentFormFields.has(value);

const firstIssuePath = (
  issue: SchemaIssue.Issue,
): readonly PropertyKey[] | undefined => {
  switch (issue._tag) {
    case "Pointer": {
      const nested = firstIssuePath(issue.issue);
      return nested === undefined ? issue.path : [...issue.path, ...nested];
    }
    case "Composite":
    case "AnyOf": {
      for (const child of issue.issues) {
        const path = firstIssuePath(child);
        if (path !== undefined) {
          return path;
        }
      }
      return undefined;
    }
    default:
      return undefined;
  }
};

const fieldForFailure = (
  issue: SchemaIssue.Issue,
  step: DeploymentStep,
): DeploymentFormField => {
  const field = firstIssuePath(issue)?.[0];
  if (isDeploymentFormField(field)) {
    return field;
  }
  if (step === "size") {
    return "instanceType";
  }
  if (step === "region") {
    return "region";
  }
  return "hostname";
};

const validateRequestForStep = (
  state: DeploymentFormState,
  step: DeploymentStep,
): Result.Result<DeploymentRequest, readonly DeploymentFieldError[]> => {
  const fieldErrors = fieldErrorsForStep(state, step);
  if (fieldErrors.length > 0) {
    return Result.fail(fieldErrors);
  }
  const decoded = decodeDeploymentRequest(stepRequestInput(state, step));
  if (Result.isFailure(decoded)) {
    return Result.fail([
      {
        field: fieldForFailure(decoded.failure.issue, step),
        message: decoded.failure.message,
      },
    ]);
  }
  return Result.succeed(decoded.success);
};

const formatFieldErrors = (errors: readonly DeploymentFieldError[]): string =>
  errors.map((error) => `${error.field}: ${error.message}`).join(" ");

export const validateDeploymentRequestForSubmit = (
  state: DeploymentFormState,
): Result.Result<DeploymentRequest, readonly DeploymentFieldError[]> =>
  validateRequestForStep(state, "review");

export const buildDeploymentRequest = (
  state: DeploymentFormState,
): Result.Result<DeploymentRequest, string> => {
  const validation = validateDeploymentRequestForSubmit(state);
  if (Result.isFailure(validation)) {
    return Result.fail(formatFieldErrors(validation.failure));
  }
  return Result.succeed(validation.success);
};

export const validateDeploymentStepFields = (
  state: DeploymentFormState,
  step: DeploymentStep = state.step,
): Result.Result<void, readonly DeploymentFieldError[]> => {
  const validation = validateRequestForStep(state, step);
  if (Result.isFailure(validation)) {
    return Result.fail(validation.failure);
  }
  return Result.succeed(undefined);
};

export const validateDeploymentStep = (
  state: DeploymentFormState,
  step: DeploymentStep = state.step,
): Result.Result<void, string> => {
  const validation = validateDeploymentStepFields(state, step);
  if (Result.isFailure(validation)) {
    return Result.fail(formatFieldErrors(validation.failure));
  }
  return Result.succeed(undefined);
};

export const nextDeploymentStep = (
  step: DeploymentStep,
): DeploymentStep | undefined => {
  const index = DeploymentSteps.indexOf(step);
  return DeploymentSteps[index + 1];
};

export const previousDeploymentStep = (
  step: DeploymentStep,
): DeploymentStep | undefined => {
  const index = DeploymentSteps.indexOf(step);
  return index <= 0 ? undefined : DeploymentSteps[index - 1];
};

export const advanceDeploymentForm = (
  state: DeploymentFormState,
): Result.Result<DeploymentFormState, string> => {
  const validation = validateDeploymentStep(state, state.step);
  if (Result.isFailure(validation)) {
    return Result.fail(validation.failure);
  }
  const next = nextDeploymentStep(state.step);
  return Result.succeed(next === undefined ? state : { ...state, step: next });
};

export const retreatDeploymentForm = (
  state: DeploymentFormState,
): DeploymentFormState => {
  const previous = previousDeploymentStep(state.step);
  return previous === undefined ? state : { ...state, step: previous };
};

export interface DeploymentProgressTarget {
  readonly to: "/deployments/$id";
  readonly params: { readonly id: string };
}

export const deploymentProgressTarget = (
  id: string,
): DeploymentProgressTarget => ({
  to: "/deployments/$id",
  params: { id },
});
