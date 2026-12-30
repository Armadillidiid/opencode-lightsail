import { useAtomSet } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { Cause, Exit, Result } from "effect";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { createDeploymentAtom } from "#/lib/connector.ts";
import {
  createDeploymentForm,
  deploymentFormView,
  resolveInstancePreset,
  summarizeDeploymentAccess,
  summarizeDeploymentRegion,
  type AccessMode,
  type DnsMode,
} from "../deployment-form.ts";
import { deploymentProgressTarget } from "../deployment-routes.ts";
import { useAwsIdentity } from "./use-aws-identity.ts";

export function useDeploymentForm() {
  const navigate = useNavigate();
  const { state: identityState, retry: retryIdentity } = useAwsIdentity();
  const createDeployment = useAtomSet(createDeploymentAtom, {
    mode: "promiseExit",
  });
  const controller = useMemo(() => createDeploymentForm(), []);
  const subscribe = useCallback(
    (listener: () => void) => controller.subscribe(listener),
    [controller],
  );
  const getSnapshot = useCallback(() => controller.getSnapshot(), [controller]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const view = deploymentFormView(snapshot);
  const { state } = view;

  const identity =
    identityState.status === "success" ? identityState.identity : undefined;
  const selectedInstancePreset = resolveInstancePreset(
    state.instanceType.trim(),
  );
  const accessSummary = summarizeDeploymentAccess(state);
  const regionSummary = summarizeDeploymentRegion(
    state,
    identity?.defaultRegion,
  );

  const handleSelectInstanceType = (instanceType: string) => {
    controller.selectInstanceType(instanceType);
  };

  const handleSelectAccessMode = (accessMode: AccessMode) => {
    controller.selectAccessMode(accessMode);
  };

  const handleHostnameChange = (hostname: string) => {
    controller.setHostname(hostname);
  };

  const handleDnsModeChange = (dnsMode: DnsMode) => {
    controller.setDnsMode(dnsMode);
  };

  const handleHostedZoneIdChange = (hostedZoneId: string) => {
    controller.setHostedZoneId(hostedZoneId);
  };

  const handleRegionChange = (region: string) => {
    controller.setRegion(region);
  };

  const handleUseDefaultRegion = () => {
    controller.useDefaultRegion();
  };

  const handleNext = () => {
    controller.next();
  };

  const handleBack = () => {
    controller.back();
  };

  const handleSubmit = () => {
    void controller.submit({
      createDeployment: async (request) => {
        const exit = await createDeployment(request);
        if (Exit.isSuccess(exit)) {
          return Result.succeed(exit.value);
        }
        return Result.fail(Cause.squash(exit.cause));
      },
      onCreated: (id) => {
        void navigate(deploymentProgressTarget(id));
      },
    });
  };

  return {
    state,
    identityState,
    retryIdentity,
    identityAvailable: identity !== undefined,
    selectedInstancePreset,
    accessSummary,
    regionSummary,
    hostnameError: view.hostnameError,
    hostedZoneIdError: view.hostedZoneIdError,
    regionError: view.regionError,
    otherStepErrors: view.otherStepErrors,
    submitting: view.submitting,
    submitFailure: view.submitFailure,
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
