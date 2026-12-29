import {
  PasswordRevealPermissionGuidance,
  type DeploymentPasswordReveal,
  type PasswordRevealUnavailableReason,
} from "@opencode-bazook/contracts";

export type PasswordCopyOutcome = "copied" | "failed";

export const PasswordRevealButtonLabel = "Reveal password once";

export const PasswordRevealWarning =
  "This password is shown only once. Save it now; it cannot be revealed again after you leave or reload this page.";

export const copyButtonLabel = (
  outcome: PasswordCopyOutcome | undefined,
): string =>
  outcome === "copied"
    ? "Copied"
    : outcome === "failed"
      ? "Retry copy"
      : "Copy";

export const copyMessage = (
  outcome: PasswordCopyOutcome | undefined,
): string => {
  switch (outcome) {
    case "copied":
      return "Password copied to clipboard.";
    case "failed":
      return "Couldn't copy automatically. Select the password and copy it manually.";
    case undefined:
      return "Store this password now. It will not be shown again.";
  }
};

export type LocalPasswordRevealState =
  | { readonly status: "idle" }
  | { readonly status: "pending" }
  | {
      readonly status: "password";
      readonly password: string;
      readonly copyOutcome?: PasswordCopyOutcome;
    }
  | { readonly status: "hidden" }
  | {
      readonly status: "unavailable";
      readonly reason: PasswordRevealUnavailableReason;
    }
  | { readonly status: "error"; readonly message: string };

export const initialLocalPasswordRevealState: LocalPasswordRevealState = {
  status: "idle",
};

export const beginPasswordReveal = (): LocalPasswordRevealState => ({
  status: "pending",
});

export const completePasswordReveal = (
  password: string,
): LocalPasswordRevealState => ({
  status: "password",
  password,
});

export const hidePasswordReveal = (
  state: LocalPasswordRevealState,
): LocalPasswordRevealState =>
  state.status === "password" ? { status: "hidden" } : state;

export const setPasswordRevealCopyOutcome = (
  state: LocalPasswordRevealState,
  copyOutcome: PasswordCopyOutcome,
): LocalPasswordRevealState =>
  state.status === "password"
    ? {
        status: "password",
        password: state.password,
        copyOutcome,
      }
    : state;

export const passwordRevealFailureState = (
  reason: PasswordRevealUnavailableReason | undefined,
  message: string,
): LocalPasswordRevealState =>
  reason === undefined
    ? { status: "error", message }
    : { status: "unavailable", reason };

export type PasswordRevealAction =
  | { readonly type: "begin" }
  | { readonly type: "complete"; readonly password: string }
  | {
      readonly type: "fail";
      readonly reason: PasswordRevealUnavailableReason | undefined;
      readonly message: string;
    }
  | { readonly type: "copy"; readonly outcome: PasswordCopyOutcome }
  | { readonly type: "hide" };

export const passwordRevealReducer = (
  state: LocalPasswordRevealState,
  action: PasswordRevealAction,
): LocalPasswordRevealState => {
  switch (action.type) {
    case "begin":
      return beginPasswordReveal();
    case "complete":
      return completePasswordReveal(action.password);
    case "fail":
      return passwordRevealFailureState(action.reason, action.message);
    case "copy":
      return setPasswordRevealCopyOutcome(state, action.outcome);
    case "hide":
      return hidePasswordReveal(state);
  }
};

export interface PasswordRevealUnavailableCopy {
  readonly title: string;
  readonly message: string;
  readonly guidance?: string;
}

export const passwordRevealUnavailableCopy = (
  reason: PasswordRevealUnavailableReason,
): PasswordRevealUnavailableCopy => {
  switch (reason) {
    case "existing_parameter":
      return {
        title: "Password not revealed here",
        message:
          "Existing Secrets parameter retained; password is not revealed here.",
        guidance:
          "Retrieve the password from the Secrets parameter, SSM Session Manager, or the Instance MOTD for break-glass access.",
      };
    case "permission_denied":
      return {
        title: "Password reveal unavailable",
        message:
          "The Local connector could not read the Secrets parameter because access was denied.",
        guidance: PasswordRevealPermissionGuidance,
      };
    case "unavailable":
      return {
        title: "Password reveal unavailable",
        message:
          "The Local connector could not read the newly generated password from the Secrets parameter.",
        guidance: PasswordRevealPermissionGuidance,
      };
    case "already_revealed":
      return {
        title: "Password no longer available",
        message: "Password was already revealed or is no longer available.",
        guidance:
          "Use the Secrets parameter, SSM Session Manager, or the Instance MOTD for break-glass access.",
      };
    case "not_succeeded":
      return {
        title: "Password reveal unavailable",
        message:
          "Password reveal is available only after a successful deployment.",
      };
  }
};

export type PasswordRevealView =
  | { readonly kind: "offer"; readonly warning: string }
  | { readonly kind: "pending" }
  | {
      readonly kind: "password";
      readonly password: string;
      readonly copyOutcome?: PasswordCopyOutcome;
    }
  | { readonly kind: "hidden" }
  | {
      readonly kind: "unavailable";
      readonly reason: PasswordRevealUnavailableReason;
    }
  | {
      readonly kind: "error";
      readonly message: string;
      readonly canRetry: boolean;
    };

export const passwordRevealView = (
  reveal: DeploymentPasswordReveal,
  local: LocalPasswordRevealState,
): PasswordRevealView => {
  switch (local.status) {
    case "pending":
      return { kind: "pending" };
    case "password":
      return {
        kind: "password",
        password: local.password,
        ...(local.copyOutcome === undefined
          ? {}
          : { copyOutcome: local.copyOutcome }),
      };
    case "hidden":
      return { kind: "hidden" };
    case "unavailable":
      return { kind: "unavailable", reason: local.reason };
    case "error":
      return {
        kind: "error",
        message: local.message,
        canRetry: reveal.available,
      };
    case "idle":
      return reveal.available
        ? { kind: "offer", warning: PasswordRevealWarning }
        : { kind: "unavailable", reason: reveal.reason };
  }
};
