import type { DeploymentRequest } from "@opencode-bazook/contracts";
import { Result } from "effect";
import {
  DeploymentSteps,
  initialDeploymentFormState,
  type AccessMode,
  type DeploymentFieldError,
  type DeploymentFormField,
  type DeploymentFormState,
  type DeploymentStep,
  type DnsMode,
} from "./deployment-form-state.ts";
import { validateDeploymentFormStep } from "./deployment-form-validation.ts";
import {
  describeDeploymentFailure,
  initialDeploymentSubmitState,
  type DeploymentSubmitFailure,
  type DeploymentSubmitState,
} from "./deployment-submit.ts";

const fieldErrorFor = (
  errors: readonly DeploymentFieldError[],
  field: DeploymentFormField,
): string | undefined => errors.find((error) => error.field === field)?.message;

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
      const validation = validateDeploymentFormStep(state, state.step);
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
      const validation = validateDeploymentFormStep(state, "review");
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
