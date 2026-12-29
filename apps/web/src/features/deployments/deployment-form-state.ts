import {
  DeploymentRequest as DeploymentRequestSchema,
  type DeploymentRequest,
} from "@opencode-bazook/contracts";
import { Result, Schema, SchemaIssue } from "effect";
import { DefaultInstanceType } from "./deployment-presets.ts";
import {
  describeDeploymentFailure,
  initialDeploymentSubmitState,
  type DeploymentSubmitFailure,
  type DeploymentSubmitState,
} from "./deployment-submit.ts";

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

const missingHostnameMessage =
  "Enter a hostname for Caddy Domain, such as opencode.example.com.";
const invalidHostnameMessage =
  "Use a bare lowercase hostname without a scheme, such as opencode.example.com.";
const missingHostedZoneIdMessage =
  "Enter a Route 53 hosted zone ID, such as Z1234567890ABC.";
const invalidHostedZoneIdMessage =
  "Use a Route 53 hosted zone ID like Z1234567890ABC.";
const invalidRegionMessage =
  "Use an AWS region code such as us-east-1 (lowercase letters, hyphens, and a trailing number).";
const invalidInstanceTypeMessage =
  "Choose a supported instance type such as t3.medium.";
const invalidExposureMessage = "Choose Caddy as the exposure mode.";
const invalidTlsModeMessage =
  "Choose Caddy HTTP or automatic HTTPS with Caddy Domain.";
const invalidDnsModeMessage =
  "Choose manual DNS or Route 53 DNS for Caddy Domain.";

const trimmedInstanceType = (state: DeploymentFormState): string =>
  state.instanceType.trim();
const trimmedHostname = (state: DeploymentFormState): string =>
  state.hostname.trim();
const trimmedHostedZoneId = (state: DeploymentFormState): string =>
  state.hostedZoneId.trim();
const trimmedRegion = (state: DeploymentFormState): string =>
  state.region.trim();

export const accessModeOf = (state: DeploymentFormState): AccessMode =>
  state.tlsMode === "auto" ? "domain" : "http";

const fieldErrorFor = (
  errors: readonly DeploymentFieldError[],
  field: DeploymentFormField,
): string | undefined => errors.find((error) => error.field === field)?.message;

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
    errors: "all",
  })(input);

const accessRequestInput = (
  state: DeploymentFormState,
): DeploymentRequestInput => {
  if (state.tlsMode === "http") {
    return { exposure: state.exposure, tlsMode: state.tlsMode };
  }
  const hostname = trimmedHostname(state);
  const hostedZoneId = trimmedHostedZoneId(state);
  return {
    exposure: state.exposure,
    tlsMode: state.tlsMode,
    ...(hostname === "" ? {} : { hostname }),
    dnsMode: state.dnsMode,
    ...(state.dnsMode === "route53" && hostedZoneId !== ""
      ? { hostedZoneId }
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
  instanceType: trimmedInstanceType(state),
  ...accessRequestInput(state),
  ...regionRequestInput(state),
});

const stepRequestInput = (
  state: DeploymentFormState,
  step: DeploymentStep,
): DeploymentRequestInput => {
  switch (step) {
    case "size":
      return { instanceType: trimmedInstanceType(state) };
    case "access":
      return accessRequestInput(state);
    case "region":
      return regionRequestInput(state);
    case "review":
      return deploymentRequestInput(state);
  }
};

const requiredFieldErrorsForStep = (
  state: DeploymentFormState,
  step: DeploymentStep,
): readonly DeploymentFieldError[] => {
  if ((step !== "access" && step !== "review") || state.tlsMode !== "auto") {
    return [];
  }
  const errors: DeploymentFieldError[] = [];
  if (trimmedHostname(state) === "") {
    errors.push({ field: "hostname", message: missingHostnameMessage });
  }
  if (state.dnsMode === "route53" && trimmedHostedZoneId(state) === "") {
    errors.push({
      field: "hostedZoneId",
      message: missingHostedZoneIdMessage,
    });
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

const issuePaths = (
  issue: SchemaIssue.Issue,
): ReadonlyArray<ReadonlyArray<PropertyKey>> => {
  switch (issue._tag) {
    case "Pointer":
      return issuePaths(issue.issue).map((path) => [...issue.path, ...path]);
    case "Composite":
    case "AnyOf":
      return issue.issues.flatMap(issuePaths);
    case "Filter":
    case "Encoding":
      return issuePaths(issue.issue);
    default:
      return [[]];
  }
};

const fallbackFieldForStep = (step: DeploymentStep): DeploymentFormField => {
  switch (step) {
    case "size":
      return "instanceType";
    case "access":
      return "hostname";
    case "region":
      return "region";
    case "review":
      // instanceType is always part of a review request, whereas hostname is
      // not sent for Caddy HTTP. Avoid blaming hostname for a root-level issue.
      return "instanceType";
  }
};

const invalidMessageForField = (field: DeploymentFormField): string => {
  switch (field) {
    case "instanceType":
      return invalidInstanceTypeMessage;
    case "exposure":
      return invalidExposureMessage;
    case "tlsMode":
      return invalidTlsModeMessage;
    case "hostname":
      return invalidHostnameMessage;
    case "dnsMode":
      return invalidDnsModeMessage;
    case "hostedZoneId":
      return invalidHostedZoneIdMessage;
    case "region":
      return invalidRegionMessage;
  }
};

const schemaFailureFieldErrors = (
  issue: SchemaIssue.Issue,
  step: DeploymentStep,
): readonly DeploymentFieldError[] => {
  const fields: DeploymentFormField[] = [];
  for (const path of issuePaths(issue)) {
    const field = path[0];
    if (isDeploymentFormField(field) && !fields.includes(field)) {
      fields.push(field);
    }
  }
  if (fields.length === 0) {
    fields.push(fallbackFieldForStep(step));
  }
  return fields.map((field) => ({
    field,
    message: invalidMessageForField(field),
  }));
};

const mergeFieldErrors = (
  first: readonly DeploymentFieldError[],
  second: readonly DeploymentFieldError[],
): readonly DeploymentFieldError[] => {
  const seen = new Set(first.map((error) => error.field));
  const merged = [...first];
  for (const error of second) {
    if (!seen.has(error.field)) {
      seen.add(error.field);
      merged.push(error);
    }
  }
  return merged;
};

const validateRequestForStep = (
  state: DeploymentFormState,
  step: DeploymentStep,
): Result.Result<DeploymentRequest, readonly DeploymentFieldError[]> => {
  const requiredErrors = requiredFieldErrorsForStep(state, step);
  const decoded = decodeDeploymentRequest(stepRequestInput(state, step));
  if (Result.isFailure(decoded)) {
    const schemaErrors = schemaFailureFieldErrors(decoded.failure.issue, step);
    return Result.fail(mergeFieldErrors(requiredErrors, schemaErrors));
  }
  if (requiredErrors.length > 0) {
    return Result.fail(requiredErrors);
  }
  return Result.succeed(decoded.success);
};

const nextDeploymentStep = (
  step: DeploymentStep,
): DeploymentStep | undefined => {
  const index = DeploymentSteps.indexOf(step);
  return DeploymentSteps[index + 1];
};

const previousDeploymentStep = (
  step: DeploymentStep,
): DeploymentStep | undefined => {
  const index = DeploymentSteps.indexOf(step);
  return index <= 0 ? undefined : DeploymentSteps[index - 1];
};

export interface DeploymentFormSnapshot {
  readonly state: DeploymentFormState;
  readonly fieldErrors: readonly DeploymentFieldError[];
  readonly submitState: DeploymentSubmitState;
}

export interface DeploymentFormSubmitEffects {
  readonly createDeployment: (
    request: DeploymentRequest,
  ) => Promise<Result.Result<{ readonly id: string }, unknown>>;
  readonly onCreated: (id: string) => void;
}

export interface DeploymentFormController {
  getSnapshot(): DeploymentFormSnapshot;
  subscribe(listener: () => void): () => void;
  selectInstanceType(instanceType: string): void;
  selectAccessMode(accessMode: AccessMode): void;
  setHostname(hostname: string): void;
  setDnsMode(dnsMode: DnsMode): void;
  setHostedZoneId(hostedZoneId: string): void;
  setRegion(region: string): void;
  useDefaultRegion(): void;
  next(): void;
  back(): void;
  submit(effects: DeploymentFormSubmitEffects): Promise<void>;
}

export interface DeploymentFormView {
  readonly state: DeploymentFormState;
  readonly hostnameError: string | undefined;
  readonly hostedZoneIdError: string | undefined;
  readonly regionError: string | undefined;
  readonly otherStepErrors: readonly DeploymentFieldError[];
  readonly submitting: boolean;
  readonly submitFailure: DeploymentSubmitFailure | undefined;
}

export const deploymentFormView = (
  snapshot: DeploymentFormSnapshot,
): DeploymentFormView => ({
  state: snapshot.state,
  hostnameError: fieldErrorFor(snapshot.fieldErrors, "hostname"),
  hostedZoneIdError: fieldErrorFor(snapshot.fieldErrors, "hostedZoneId"),
  regionError: fieldErrorFor(snapshot.fieldErrors, "region"),
  otherStepErrors: snapshot.fieldErrors.filter(
    (error) =>
      error.field !== "hostname" &&
      error.field !== "hostedZoneId" &&
      error.field !== "region",
  ),
  submitting: snapshot.submitState.status === "submitting",
  submitFailure:
    snapshot.submitState.status === "failed"
      ? snapshot.submitState.failure
      : undefined,
});

const noFieldErrors: readonly DeploymentFieldError[] = [];

const withoutFieldErrors = (
  errors: readonly DeploymentFieldError[],
  fields: readonly DeploymentFormField[],
): readonly DeploymentFieldError[] => {
  const removed = new Set(fields);
  return errors.some((error) => removed.has(error.field))
    ? errors.filter((error) => !removed.has(error.field))
    : errors;
};

const invokeCreateDeployment = async (
  effects: DeploymentFormSubmitEffects,
  request: DeploymentRequest,
): Promise<Result.Result<{ readonly id: string }, unknown>> => {
  try {
    return await effects.createDeployment(request);
  } catch (error) {
    return Result.fail(error);
  }
};

export const createDeploymentForm = (options?: {
  readonly initialState?: DeploymentFormState;
}): DeploymentFormController => {
  let state = options?.initialState ?? initialDeploymentFormState;
  let fieldErrors: readonly DeploymentFieldError[] = noFieldErrors;
  let submitState: DeploymentSubmitState = initialDeploymentSubmitState;
  let snapshot: DeploymentFormSnapshot | undefined;
  let activeSubmit: Promise<void> | undefined;
  const listeners = new Set<() => void>();

  const getSnapshot = (): DeploymentFormSnapshot => {
    if (snapshot === undefined) {
      snapshot = { state, fieldErrors, submitState };
    }
    return snapshot;
  };

  const publish = (
    nextState: DeploymentFormState,
    nextFieldErrors: readonly DeploymentFieldError[],
    nextSubmitState: DeploymentSubmitState,
  ): void => {
    if (
      nextState === state &&
      nextFieldErrors === fieldErrors &&
      nextSubmitState === submitState
    ) {
      return;
    }
    state = nextState;
    fieldErrors = nextFieldErrors;
    submitState = nextSubmitState;
    snapshot = undefined;
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const isLocked = (): boolean => activeSubmit !== undefined;

  const applyEdit = (
    nextState: DeploymentFormState,
    clearedFields: readonly DeploymentFormField[] | "all",
  ): void => {
    if (isLocked()) {
      return;
    }
    const nextFieldErrors =
      clearedFields === "all"
        ? fieldErrors.length === 0
          ? fieldErrors
          : noFieldErrors
        : withoutFieldErrors(fieldErrors, clearedFields);
    const nextSubmitState =
      submitState.status === "failed"
        ? initialDeploymentSubmitState
        : submitState;
    publish(nextState, nextFieldErrors, nextSubmitState);
  };

  const withField = <K extends keyof DeploymentFormState>(
    key: K,
    value: DeploymentFormState[K],
  ): DeploymentFormState =>
    state[key] === value ? state : { ...state, [key]: value };

  return {
    getSnapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    selectInstanceType: (instanceType) => {
      applyEdit(withField("instanceType", instanceType), "all");
    },
    selectAccessMode: (accessMode) => {
      applyEdit(
        withField("tlsMode", accessMode === "domain" ? "auto" : "http"),
        "all",
      );
    },
    setHostname: (hostname) => {
      applyEdit(withField("hostname", hostname), ["hostname"]);
    },
    setDnsMode: (dnsMode) => {
      applyEdit(withField("dnsMode", dnsMode), "all");
    },
    setHostedZoneId: (hostedZoneId) => {
      applyEdit(withField("hostedZoneId", hostedZoneId), ["hostedZoneId"]);
    },
    setRegion: (region) => {
      applyEdit(withField("region", region), ["region"]);
    },
    useDefaultRegion: () => {
      applyEdit(withField("region", ""), ["region"]);
    },
    next: () => {
      if (isLocked()) {
        return;
      }
      const validation = validateRequestForStep(state, state.step);
      if (Result.isFailure(validation)) {
        publish(state, validation.failure, submitState);
        return;
      }
      const nextStep = nextDeploymentStep(state.step);
      const nextState =
        nextStep === undefined ? state : { ...state, step: nextStep };
      const nextFieldErrors =
        fieldErrors.length === 0 ? fieldErrors : noFieldErrors;
      publish(nextState, nextFieldErrors, submitState);
    },
    back: () => {
      if (isLocked()) {
        return;
      }
      const previous = previousDeploymentStep(state.step);
      const nextState =
        previous === undefined ? state : { ...state, step: previous };
      const nextFieldErrors =
        fieldErrors.length === 0 ? fieldErrors : noFieldErrors;
      const nextSubmitState =
        submitState.status === "idle"
          ? submitState
          : initialDeploymentSubmitState;
      publish(nextState, nextFieldErrors, nextSubmitState);
    },
    submit: (effects) => {
      if (activeSubmit !== undefined) {
        return activeSubmit;
      }
      const validation = validateRequestForStep(state, "review");
      if (Result.isFailure(validation)) {
        const failure: DeploymentSubmitFailure = {
          kind: "validation",
          title: "Check deployment settings",
          message:
            "Fix the invalid fields and retry. Your form values have been preserved.",
          fieldErrors: validation.failure,
        };
        publish(state, validation.failure, {
          status: "failed",
          failure,
        });
        return Promise.resolve();
      }
      const request = validation.success;
      const run = (async () => {
        await Promise.resolve();
        try {
          const outcome = await invokeCreateDeployment(effects, request);
          if (Result.isSuccess(outcome)) {
            try {
              effects.onCreated(outcome.success.id);
            } finally {
              activeSubmit = undefined;
              publish(state, fieldErrors, initialDeploymentSubmitState);
            }
            return;
          }
          publish(state, fieldErrors, {
            status: "failed",
            failure: describeDeploymentFailure(outcome.failure),
          });
        } finally {
          activeSubmit = undefined;
        }
      })();
      activeSubmit = run;
      publish(state, noFieldErrors, { status: "submitting" });
      return run;
    },
  };
};
