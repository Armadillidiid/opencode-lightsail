import {
  ConnectorConflict,
  ConnectorForbidden,
  ConnectorInvalidRequest,
  ConnectorNotFound,
  ConnectorProtocolError,
  ConnectorTimeout,
  ConnectorUnauthorized,
  ConnectorUnreachable,
} from "@opencode-bazook/client-runtime";
import {
  DeploymentRequest as DeploymentRequestSchema,
  DeploymentStackId,
  RegionPattern,
  type DeploymentRequest,
} from "@opencode-bazook/contracts";
import { Result, Schema } from "effect";

export const DeploymentSteps = ["size", "access", "region", "review"] as const;
export type DeploymentStep = (typeof DeploymentSteps)[number];

export interface InstancePreset {
  readonly id: "small" | "medium" | "large";
  readonly name: string;
  readonly instanceType: string;
  readonly vcpu: number;
  readonly memoryGiB: number;
  readonly diskGiB: 80;
  readonly hourlyUsd: number;
  readonly monthlyUsd: number;
  readonly recommended: boolean;
  readonly rationale: string;
}

export const InstancePricingNote =
  "Approximate Linux on-demand us-east-1 prices (730 h/month). Prices vary by deployment region and exclude EBS and data transfer.";

const smallInstancePreset = {
  id: "small",
  name: "Small",
  instanceType: "t3.small",
  vcpu: 2,
  memoryGiB: 2,
  diskGiB: 80,
  hourlyUsd: 0.0208,
  monthlyUsd: 15.18,
  recommended: false,
  rationale: "Lowest cost for light, single-operator use.",
} as const satisfies InstancePreset;

const mediumInstancePreset = {
  id: "medium",
  name: "Medium",
  instanceType: "t3.medium",
  vcpu: 2,
  memoryGiB: 4,
  diskGiB: 80,
  hourlyUsd: 0.0416,
  monthlyUsd: 30.37,
  recommended: true,
  rationale: "Balanced default for typical OpenCode workloads.",
} as const satisfies InstancePreset;

const largeInstancePreset = {
  id: "large",
  name: "Large",
  instanceType: "t3.large",
  vcpu: 2,
  memoryGiB: 8,
  diskGiB: 80,
  hourlyUsd: 0.0832,
  monthlyUsd: 60.74,
  recommended: false,
  rationale: "More headroom for heavier sessions and builds.",
} as const satisfies InstancePreset;

export const InstancePresets = [
  smallInstancePreset,
  mediumInstancePreset,
  largeInstancePreset,
] as const satisfies readonly InstancePreset[];

export const DefaultInstancePreset = mediumInstancePreset;
export const DefaultInstanceType = DefaultInstancePreset.instanceType;

export const resolveInstancePreset = (
  instanceType: string | undefined,
): InstancePreset => {
  if (instanceType !== undefined) {
    const preset = InstancePresets.find(
      (candidate) => candidate.instanceType === instanceType,
    );
    if (preset !== undefined) {
      return preset;
    }
  }
  return DefaultInstancePreset;
};

export const selectInstanceType = (
  state: DeploymentFormState,
  instanceType: string,
): DeploymentFormState => ({
  ...state,
  instanceType,
});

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

const HostnamePattern =
  /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const HostedZoneIdPattern = /^Z[A-Z0-9]{1,31}$/;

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

export const formatInstanceHourlyPrice = (preset: InstancePreset): string =>
  `~$${preset.hourlyUsd.toFixed(4)}/hr`;

export const formatInstanceMonthlyPrice = (preset: InstancePreset): string =>
  `~$${preset.monthlyUsd.toFixed(2)}/mo`;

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

export const validateAccessFields = (
  state: DeploymentFormState,
): readonly DeploymentFieldError[] => {
  if (state.tlsMode === "http") {
    return [];
  }
  const errors: DeploymentFieldError[] = [];
  const hostname = state.hostname.trim();
  if (hostname === "") {
    errors.push({
      field: "hostname",
      message:
        "Enter a hostname for Caddy Domain, such as opencode.example.com.",
    });
  } else if (!HostnamePattern.test(hostname)) {
    errors.push({
      field: "hostname",
      message:
        "Use a bare lowercase hostname without a scheme, such as opencode.example.com.",
    });
  }
  if (state.dnsMode === "route53") {
    const hostedZoneId = state.hostedZoneId.trim();
    if (hostedZoneId === "") {
      errors.push({
        field: "hostedZoneId",
        message: "Enter a Route 53 hosted zone ID, such as Z1234567890ABC.",
      });
    } else if (!HostedZoneIdPattern.test(hostedZoneId)) {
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
  const region = state.region.trim();
  if (region === "" || RegionPattern.test(region)) {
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
  const region = state.region.trim();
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
  const hostname = state.hostname.trim();
  if (state.dnsMode === "route53") {
    return {
      mode: "domain",
      heading: "Caddy Domain",
      exposure: state.exposure,
      tlsMode: "auto",
      hostname,
      dnsMode: "route53",
      hostedZoneId: state.hostedZoneId.trim(),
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

const decodeDeploymentRequest = (
  input: unknown,
): Result.Result<DeploymentRequest, string> => {
  const decoded = Schema.decodeUnknownResult(DeploymentRequestSchema, {
    onExcessProperty: "error",
  })(input);
  if (Result.isFailure(decoded)) {
    return Result.fail(decoded.failure.message);
  }
  return Result.succeed(decoded.success);
};

const accessRequestInput = (
  state: DeploymentFormState,
): Record<string, unknown> => {
  if (state.tlsMode === "http") {
    return { exposure: state.exposure, tlsMode: state.tlsMode };
  }
  const input: Record<string, unknown> = {
    exposure: state.exposure,
    tlsMode: state.tlsMode,
    hostname: state.hostname.trim(),
    dnsMode: state.dnsMode,
  };
  if (state.dnsMode === "route53") {
    input.hostedZoneId = state.hostedZoneId.trim();
  }
  return input;
};

const deploymentRequestInput = (
  state: DeploymentFormState,
): Record<string, unknown> => {
  const input: Record<string, unknown> = {
    instanceType: state.instanceType,
    ...accessRequestInput(state),
    stackId: DeploymentStackId,
  };
  const region = state.region.trim();
  if (region !== "") {
    input.region = region;
  }
  return input;
};

const stepRequestInput = (
  state: DeploymentFormState,
  step: DeploymentStep,
): Record<string, unknown> => {
  switch (step) {
    case "size":
      return { instanceType: state.instanceType };
    case "access":
      return accessRequestInput(state);
    case "region": {
      const region = state.region.trim();
      return region === "" ? {} : { region };
    }
    case "review":
      return deploymentRequestInput(state);
  }
};

const formatFieldErrors = (errors: readonly DeploymentFieldError[]): string =>
  errors.map((error) => `${error.field}: ${error.message}`).join(" ");

const inferFailureField = (
  message: string,
  step: DeploymentStep,
): DeploymentFormField => {
  const fields: readonly DeploymentFormField[] = [
    "instanceType",
    "region",
    "hostname",
    "hostedZoneId",
    "dnsMode",
    "tlsMode",
    "exposure",
  ];
  const matched = fields.find((field) => message.includes(field));
  if (matched !== undefined) {
    return matched;
  }
  if (step === "size") return "instanceType";
  if (step === "region") return "region";
  return "hostname";
};

export const validateDeploymentRequestForSubmit = (
  state: DeploymentFormState,
): Result.Result<DeploymentRequest, readonly DeploymentFieldError[]> => {
  const fieldErrors = [
    ...validateAccessFields(state),
    ...validateRegionFields(state),
  ];
  if (fieldErrors.length > 0) {
    return Result.fail(fieldErrors);
  }
  const decoded = decodeDeploymentRequest(deploymentRequestInput(state));
  if (Result.isFailure(decoded)) {
    return Result.fail([
      {
        field: inferFailureField(decoded.failure, "review"),
        message: decoded.failure,
      },
    ]);
  }
  return Result.succeed(decoded.success);
};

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
  const fieldErrors: DeploymentFieldError[] = [];
  if (step === "access" || step === "review") {
    fieldErrors.push(...validateAccessFields(state));
  }
  if (step === "region" || step === "review") {
    fieldErrors.push(...validateRegionFields(state));
  }
  if (fieldErrors.length > 0) {
    return Result.fail(fieldErrors);
  }
  const decoded = decodeDeploymentRequest(stepRequestInput(state, step));
  if (Result.isFailure(decoded)) {
    return Result.fail([
      {
        field: inferFailureField(decoded.failure, step),
        message: decoded.failure,
      },
    ]);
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

export type DeploymentSubmitFailureKind =
  | "conflict"
  | "validation"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "unreachable"
  | "timeout"
  | "protocol"
  | "unknown";

export interface DeploymentSubmitFailure {
  readonly kind: DeploymentSubmitFailureKind;
  readonly title: string;
  readonly message: string;
  readonly fieldErrors?: readonly DeploymentFieldError[];
}

const preserveStateGuidance = "Your form values have been preserved.";

const ensureSentence = (message: string): string => {
  const trimmed = message.trim();
  if (trimmed === "") {
    return "";
  }
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
};

export const describeDeploymentFailure = (
  error: unknown,
): DeploymentSubmitFailure => {
  if (error instanceof ConnectorConflict) {
    return {
      kind: "conflict",
      title: "A deployment is already active",
      message: `Only one deployment can be active at a time. Wait for it to finish, then retry from this form. ${preserveStateGuidance}`,
    };
  }
  if (error instanceof ConnectorUnauthorized) {
    return {
      kind: "unauthorized",
      title: "Connector session rejected",
      message: `Reconnect to the Local connector and try again. ${preserveStateGuidance}`,
    };
  }
  if (error instanceof ConnectorForbidden) {
    return {
      kind: "forbidden",
      title: "Connector origin rejected",
      message: `Open the app from an allowed origin and try again. ${preserveStateGuidance}`,
    };
  }
  if (error instanceof ConnectorInvalidRequest) {
    const detail = ensureSentence(error.message);
    return {
      kind: "validation",
      title: "Deployment request was rejected",
      message: `${detail === "" ? "The Local connector rejected the deployment request." : detail} Correct the deployment settings and retry. ${preserveStateGuidance}`,
    };
  }
  if (error instanceof ConnectorNotFound) {
    return {
      kind: "not_found",
      title: "Deployment not found",
      message: "The deployment could not be found. It may have been removed.",
    };
  }
  if (error instanceof ConnectorUnreachable) {
    return {
      kind: "unreachable",
      title: "Local connector unreachable",
      message: `Start the Local connector and confirm it is running, then retry. ${preserveStateGuidance}`,
    };
  }
  if (error instanceof ConnectorTimeout) {
    return {
      kind: "timeout",
      title: "Local connector timed out",
      message: `The request timed out waiting for the Local connector. Retry when it is responsive. ${preserveStateGuidance}`,
    };
  }
  if (error instanceof ConnectorProtocolError) {
    return {
      kind: "protocol",
      title: "Unexpected connector response",
      message: `Check the connector and web app versions, then retry. ${preserveStateGuidance}`,
    };
  }
  return {
    kind: "unknown",
    title: "Could not reach the Local connector",
    message: `Check that the Local connector is running, then retry. ${preserveStateGuidance}`,
  };
};

export const describeDeploymentError = (error: unknown): string => {
  const failure = describeDeploymentFailure(error);
  return `${failure.title}: ${failure.message}`;
};

export type DeploymentSubmitState =
  | { readonly status: "idle" }
  | { readonly status: "submitting" }
  | {
      readonly status: "failed";
      readonly failure: DeploymentSubmitFailure;
    };

export const initialDeploymentSubmitState: DeploymentSubmitState = {
  status: "idle",
};

export interface DeploymentCreateOutcomeResult {
  readonly id: string;
}

export interface DeploymentSubmitterOptions {
  readonly createDeployment: (
    request: DeploymentRequest,
  ) => Promise<Result.Result<DeploymentCreateOutcomeResult, unknown>>;
  readonly onChange: (state: DeploymentSubmitState) => void;
  readonly onCreated: (id: string) => void;
  readonly onValidationFailure?: (
    errors: readonly DeploymentFieldError[],
  ) => void;
}

export interface DeploymentSubmitter {
  readonly submit: (state: DeploymentFormState) => Promise<void>;
  readonly reset: () => void;
  readonly getState: () => DeploymentSubmitState;
  readonly isSubmitting: () => boolean;
}

/**
 * Coordinates one create request per form instance. Duplicate calls while a
 * request is in flight share the active promise, failures keep the existing
 * form state untouched, and retrying submits the current state again.
 */
export const createDeploymentSubmitter = (
  options: DeploymentSubmitterOptions,
): DeploymentSubmitter => {
  let state: DeploymentSubmitState = initialDeploymentSubmitState;
  let activeSubmit: Promise<void> | undefined;

  const update = (next: DeploymentSubmitState) => {
    state = next;
    options.onChange(next);
  };

  const submit = (formState: DeploymentFormState): Promise<void> => {
    if (activeSubmit !== undefined) {
      return activeSubmit;
    }
    const validation = validateDeploymentRequestForSubmit(formState);
    if (Result.isFailure(validation)) {
      options.onValidationFailure?.(validation.failure);
      update({
        status: "failed",
        failure: {
          kind: "validation",
          title: "Check deployment settings",
          message: `Fix the invalid fields and retry. ${preserveStateGuidance}`,
          fieldErrors: validation.failure,
        },
      });
      return Promise.resolve();
    }

    const request = validation.success;
    update({ status: "submitting" });
    const run = (async () => {
      let outcome: Result.Result<DeploymentCreateOutcomeResult, unknown>;
      try {
        outcome = await options.createDeployment(request);
      } catch (error) {
        outcome = Result.fail(error);
      }
      activeSubmit = undefined;
      if (Result.isSuccess(outcome)) {
        update(initialDeploymentSubmitState);
        options.onCreated(outcome.success.id);
        return;
      }
      update({
        status: "failed",
        failure: describeDeploymentFailure(outcome.failure),
      });
    })();
    activeSubmit = run;
    return run;
  };

  const reset = () => {
    if (activeSubmit !== undefined) {
      return;
    }
    if (state.status !== "idle") {
      update(initialDeploymentSubmitState);
    }
  };

  return {
    submit,
    reset,
    getState: () => state,
    isSubmitting: () => activeSubmit !== undefined,
  };
};
