import {
  DeploymentRequest as DeploymentRequestSchema,
  type DeploymentRequest,
} from "@opencode-bazook/contracts";
import { Result, Schema, SchemaIssue } from "effect";
import {
  type DeploymentFieldError,
  type DeploymentFormField,
  type DeploymentFormState,
  type DeploymentStep,
  trimmedHostname,
  trimmedHostedZoneId,
  trimmedInstanceType,
  trimmedRegion,
} from "./deployment-form-state.ts";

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

export const validateDeploymentFormStep = (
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
