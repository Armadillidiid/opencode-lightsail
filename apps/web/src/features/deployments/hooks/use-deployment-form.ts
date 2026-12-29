import { useAtomSet } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { Cause, Exit, Result } from "effect";
import { useMemo, useState } from "react";
import { createDeploymentAtom } from "#/lib/connector.ts";
import {
  advanceDeploymentForm,
  createDeploymentSubmitter,
  fieldErrorFor,
  initialDeploymentFormState,
  initialDeploymentSubmitState,
  resolveInstancePreset,
  retreatDeploymentForm,
  selectAccessMode,
  selectInstanceType,
  setAccessDnsMode,
  setAccessHostedZoneId,
  setAccessHostname,
  setDeploymentRegion,
  summarizeDeploymentAccess,
  summarizeDeploymentRegion,
  validateDeploymentStepFields,
  type AccessMode,
  type DeploymentFieldError,
  type DeploymentFormField,
  type DeploymentStep,
  type DeploymentSubmitState,
  type DnsMode,
} from "../deployment-form.ts";
import { deploymentProgressTarget } from "../deployment-routes.ts";
import { useAwsIdentity } from "./use-aws-identity.ts";

const fallbackErrorFieldFor = (step: DeploymentStep): DeploymentFormField => {
  switch (step) {
    case "size":
      return "instanceType";
    case "access":
    case "review":
      return "hostname";
    case "region":
      return "region";
  }
};

export function useDeploymentForm() {
  const navigate = useNavigate();
  const { state: identityState, retry: retryIdentity } = useAwsIdentity();
  const createDeployment = useAtomSet(createDeploymentAtom, {
    mode: "promiseExit",
  });
  const [formState, setFormState] = useState(initialDeploymentFormState);
  const [stepErrors, setStepErrors] = useState<readonly DeploymentFieldError[]>(
    [],
  );
  const [submitState, setSubmitState] = useState<DeploymentSubmitState>(
    initialDeploymentSubmitState,
  );
  const submitter = useMemo(
    () =>
      createDeploymentSubmitter({
        createDeployment: async (request) => {
          const exit = await createDeployment(request);
          if (Exit.isSuccess(exit)) {
            return Result.succeed(exit.value);
          }
          return Result.fail(Cause.squash(exit.cause));
        },
        onChange: setSubmitState,
        onCreated: (id) => {
          void navigate(deploymentProgressTarget(id));
        },
        onValidationFailure: setStepErrors,
      }),
    [createDeployment, navigate],
  );

  const identity =
    identityState.status === "success" ? identityState.identity : undefined;
  const selectedInstancePreset = resolveInstancePreset(formState.instanceType);
  const accessSummary = summarizeDeploymentAccess(formState);
  const regionSummary = summarizeDeploymentRegion(
    formState,
    identity?.defaultRegion,
  );
  const hostnameError = fieldErrorFor(stepErrors, "hostname");
  const hostedZoneIdError = fieldErrorFor(stepErrors, "hostedZoneId");
  const regionError = fieldErrorFor(stepErrors, "region");
  const otherStepErrors = stepErrors.filter(
    (error) =>
      error.field !== "hostname" &&
      error.field !== "hostedZoneId" &&
      error.field !== "region",
  );
  const submitting = submitState.status === "submitting";
  const submitFailure =
    submitState.status === "failed" ? submitState.failure : undefined;

  const clearFieldError = (field: DeploymentFormField) => {
    setStepErrors((current) =>
      current.filter((error) => error.field !== field),
    );
  };

  const handleSelectInstanceType = (instanceType: string) => {
    setStepErrors([]);
    setFormState((current) => selectInstanceType(current, instanceType));
  };

  const handleSelectAccessMode = (accessMode: AccessMode) => {
    setStepErrors([]);
    setFormState((current) => selectAccessMode(current, accessMode));
  };

  const handleHostnameChange = (hostname: string) => {
    clearFieldError("hostname");
    setFormState((current) => setAccessHostname(current, hostname));
  };

  const handleDnsModeChange = (dnsMode: DnsMode) => {
    setStepErrors([]);
    setFormState((current) => setAccessDnsMode(current, dnsMode));
  };

  const handleHostedZoneIdChange = (hostedZoneId: string) => {
    clearFieldError("hostedZoneId");
    setFormState((current) => setAccessHostedZoneId(current, hostedZoneId));
  };

  const handleRegionChange = (region: string) => {
    clearFieldError("region");
    setFormState((current) => setDeploymentRegion(current, region));
  };

  const handleUseDefaultRegion = () => {
    clearFieldError("region");
    setFormState((current) => setDeploymentRegion(current, ""));
  };

  const handleNext = () => {
    const validation = validateDeploymentStepFields(formState);
    if (Result.isFailure(validation)) {
      setStepErrors(validation.failure);
      return;
    }
    const advanced = advanceDeploymentForm(formState);
    if (Result.isFailure(advanced)) {
      setStepErrors([
        {
          field: fallbackErrorFieldFor(formState.step),
          message: advanced.failure,
        },
      ]);
      return;
    }
    setStepErrors([]);
    setFormState(advanced.success);
  };

  const handleBack = () => {
    submitter.reset();
    setStepErrors([]);
    setFormState((current) => retreatDeploymentForm(current));
  };

  const handleSubmit = () => {
    void submitter.submit(formState);
  };

  return {
    state: formState,
    identityState,
    retryIdentity,
    identityAvailable: identity !== undefined,
    selectedInstancePreset,
    accessSummary,
    regionSummary,
    hostnameError,
    hostedZoneIdError,
    regionError,
    otherStepErrors,
    submitting,
    submitFailure,
    handleSelectInstanceType,
    handleSelectAccessMode,
    handleHostnameChange,
    handleDnsModeChange,
    handleHostedZoneIdChange,
    handleRegionChange,
    handleUseDefaultRegion,
    handleNext,
    handleBack,
    handleSubmit,
  };
}
