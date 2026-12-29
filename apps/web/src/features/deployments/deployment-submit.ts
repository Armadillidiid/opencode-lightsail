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
import type { DeploymentRequest } from "@opencode-bazook/contracts";
import { Result } from "effect";
import {
  validateDeploymentRequestForSubmit,
  type DeploymentFieldError,
  type DeploymentFormState,
} from "./deployment-form-state.ts";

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

const withPreservedState = (message: string): string =>
  `${message} ${preserveStateGuidance}`;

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
      message: withPreservedState(
        "Only one deployment can be active at a time. Wait for it to finish, then retry from this form.",
      ),
    };
  }
  if (error instanceof ConnectorUnauthorized) {
    return {
      kind: "unauthorized",
      title: "Connector session rejected",
      message: withPreservedState(
        "Reconnect to the Local connector and try again.",
      ),
    };
  }
  if (error instanceof ConnectorForbidden) {
    return {
      kind: "forbidden",
      title: "Connector origin rejected",
      message: withPreservedState(
        "Open the app from an allowed origin and try again.",
      ),
    };
  }
  if (error instanceof ConnectorInvalidRequest) {
    const detail = ensureSentence(error.message);
    return {
      kind: "validation",
      title: "Deployment request was rejected",
      message: withPreservedState(
        `${detail === "" ? "The Local connector rejected the deployment request." : detail} Correct the deployment settings and retry.`,
      ),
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
      message: withPreservedState(
        "Start the Local connector and confirm it is running, then retry.",
      ),
    };
  }
  if (error instanceof ConnectorTimeout) {
    return {
      kind: "timeout",
      title: "Local connector timed out",
      message: withPreservedState(
        "The request timed out waiting for the Local connector. Retry when it is responsive.",
      ),
    };
  }
  if (error instanceof ConnectorProtocolError) {
    return {
      kind: "protocol",
      title: "Unexpected connector response",
      message: withPreservedState(
        "Check the connector and web app versions, then retry.",
      ),
    };
  }
  return {
    kind: "unknown",
    title: "Could not reach the Local connector",
    message: withPreservedState(
      "Check that the Local connector is running, then retry.",
    ),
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
