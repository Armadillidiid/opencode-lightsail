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

export interface PasswordRevealFailure {
  readonly message: string;
  readonly reason: PasswordRevealUnavailableReason | undefined;
}

export type PasswordRevealState =
  | { readonly kind: "offer" }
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
      readonly terminal: boolean;
    }
  | {
      readonly kind: "error";
      readonly message: string;
      readonly canRetry: boolean;
    };

export type PasswordRevealEvent =
  | { readonly type: "begin" }
  | { readonly type: "revealed"; readonly password: string }
  | {
      readonly type: "failed";
      readonly failure: PasswordRevealFailure;
      readonly canRetry: boolean;
    }
  | { readonly type: "copied"; readonly outcome: PasswordCopyOutcome }
  | { readonly type: "hide" }
  | { readonly type: "sync"; readonly reveal: DeploymentPasswordReveal };

export const initialPasswordRevealState = (
  reveal: DeploymentPasswordReveal,
): PasswordRevealState =>
  reveal.available
    ? { kind: "offer" }
    : { kind: "unavailable", reason: reveal.reason, terminal: false };

export const passwordRevealAvailabilityKey = (
  reveal: DeploymentPasswordReveal,
): string => (reveal.available ? "available" : `unavailable:${reveal.reason}`);

export const passwordRevealReducer = (
  state: PasswordRevealState,
  event: PasswordRevealEvent,
): PasswordRevealState => {
  switch (event.type) {
    case "begin": {
      if (state.kind === "offer") {
        return { kind: "pending" };
      }
      if (state.kind === "error" && state.canRetry) {
        return { kind: "pending" };
      }
      return state;
    }
    case "revealed":
      return state.kind === "pending"
        ? { kind: "password", password: event.password }
        : state;
    case "failed": {
      if (state.kind !== "pending") {
        return state;
      }
      if (event.failure.reason !== undefined) {
        return {
          kind: "unavailable",
          reason: event.failure.reason,
          terminal: true,
        };
      }
      return {
        kind: "error",
        message: event.failure.message,
        canRetry: event.canRetry,
      };
    }
    case "copied":
      return state.kind === "password" && state.copyOutcome !== event.outcome
        ? {
            kind: "password",
            password: state.password,
            copyOutcome: event.outcome,
          }
        : state;
    case "hide":
      return state.kind === "password" ? { kind: "hidden" } : state;
    case "sync":
      return syncPasswordReveal(state, event.reveal);
  }
};

const syncPasswordReveal = (
  state: PasswordRevealState,
  reveal: DeploymentPasswordReveal,
): PasswordRevealState => {
  switch (state.kind) {
    case "offer":
      return reveal.available
        ? state
        : { kind: "unavailable", reason: reveal.reason, terminal: false };
    case "unavailable":
      if (state.terminal) {
        return state;
      }
      if (reveal.available) {
        return { kind: "offer" };
      }
      return state.reason === reveal.reason
        ? state
        : {
            kind: "unavailable",
            reason: reveal.reason,
            terminal: false,
          };
    case "error":
      return state.canRetry === reveal.available
        ? state
        : {
            kind: "error",
            message: state.message,
            canRetry: reveal.available,
          };
    case "pending":
    case "password":
    case "hidden":
      return state;
  }
};

export interface PasswordRevealStore {
  readonly getState: () => PasswordRevealState;
  readonly subscribe: (listener: () => void) => () => void;
  readonly dispatch: (event: PasswordRevealEvent) => PasswordRevealState;
}

export const createPasswordRevealStore = (
  reveal: DeploymentPasswordReveal,
): PasswordRevealStore => {
  let state = initialPasswordRevealState(reveal);
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispatch: (event) => {
      const next = passwordRevealReducer(state, event);
      if (next !== state) {
        state = next;
        for (const listener of [...listeners]) {
          listener();
        }
      }
      return state;
    },
  };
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
