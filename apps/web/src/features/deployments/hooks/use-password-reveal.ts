import type {
  DeploymentPasswordReveal,
  DeploymentPasswordRevealResponse,
  PasswordRevealUnavailableReason,
} from "@opencode-bazook/contracts";
import { classifyConnectorFailure } from "@opencode-bazook/client-runtime";
import { useEffect, useReducer, useRef } from "react";
import { copyTextToClipboard } from "#/features/connector/clipboard.ts";
import {
  initialLocalPasswordRevealState,
  passwordRevealReducer,
  passwordRevealView,
  type PasswordRevealView,
} from "../password-reveal.ts";

export interface UsePasswordRevealOptions {
  readonly id: string;
  readonly reveal: DeploymentPasswordReveal;
  readonly onRevealPassword: (
    id: string,
  ) => Promise<DeploymentPasswordRevealResponse>;
}

export interface PasswordRevealController {
  readonly view: PasswordRevealView;
  readonly onReveal: () => void;
  readonly onCopy: () => void;
  readonly onHide: () => void;
}

export interface PasswordRevealFailure {
  readonly message: string;
  readonly reason: PasswordRevealUnavailableReason | undefined;
}

export const describePasswordRevealFailure = (
  error: unknown,
): PasswordRevealFailure => {
  const failure = classifyConnectorFailure(error);
  return {
    message:
      failure.message.trim().length > 0
        ? failure.message
        : "Could not reveal password.",
    reason:
      failure.category === "password_reveal_unavailable"
        ? failure.reason
        : undefined,
  };
};

export function usePasswordReveal({
  id,
  reveal,
  onRevealPassword,
}: UsePasswordRevealOptions): PasswordRevealController {
  const [local, dispatch] = useReducer(
    passwordRevealReducer,
    initialLocalPasswordRevealState,
  );
  const pendingRef = useRef(false);
  const mountedRef = useRef(true);
  const view = passwordRevealView(reveal, local);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pendingRef.current = false;
    };
  }, []);

  const locked =
    local.status === "pending" ||
    local.status === "password" ||
    local.status === "hidden";

  const onReveal = () => {
    if (pendingRef.current || locked) {
      return;
    }
    pendingRef.current = true;
    dispatch({ type: "begin" });
    void (async () => {
      try {
        const response = await onRevealPassword(id);
        if (!mountedRef.current) {
          return;
        }
        pendingRef.current = false;
        dispatch({ type: "complete", password: response.password });
      } catch (error) {
        if (!mountedRef.current) {
          return;
        }
        pendingRef.current = false;
        const failure = describePasswordRevealFailure(error);
        dispatch({
          type: "fail",
          reason: failure.reason,
          message: failure.message,
        });
      }
    })();
  };

  const onCopy = () => {
    if (view.kind !== "password") {
      return;
    }
    const password = view.password;
    void copyTextToClipboard(password).then((outcome) => {
      if (mountedRef.current) {
        dispatch({ type: "copy", outcome });
      }
    });
  };

  const onHide = () => {
    dispatch({ type: "hide" });
  };

  return { view, onReveal, onCopy, onHide };
}
