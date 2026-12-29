import { useState } from "react";
import type { SubmitEvent } from "react";
import type { ConnectorAuthValidationError } from "#/lib/connector-state.ts";
import type { UsePortInputController } from "./use-port-input.ts";

export interface UseManualTokenFormOptions {
  readonly portInput: UsePortInputController;
  readonly authError: ConnectorAuthValidationError | undefined;
  readonly authenticate: (token: string, port: number) => void;
  readonly clearAuthError: () => void;
  readonly disconnect: () => void;
}

export function useManualTokenForm(options: UseManualTokenFormOptions) {
  const { portInput, authError, authenticate, clearAuthError, disconnect } =
    options;
  const [tokenInput, setTokenInput] = useState("");
  const [showToken, setShowToken] = useState(false);

  const tokenError =
    authError?.field === "token" ? authError.message : undefined;
  const portError =
    portInput.localPortError ??
    (authError?.field === "port" ? authError.message : undefined);

  const handleTokenChange = (value: string) => {
    setTokenInput(value);
    if (authError?.field === "token") {
      clearAuthError();
    }
  };

  const handlePortChange = (value: string) => {
    portInput.change(value);
    if (authError?.field === "port") {
      clearAuthError();
    }
  };

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = portInput.validate();
    if (!parsed.ok) {
      return;
    }
    authenticate(tokenInput.trim(), parsed.port);
  };

  const handleDisconnect = () => {
    setTokenInput("");
    setShowToken(false);
    portInput.clearError();
    clearAuthError();
    disconnect();
  };

  const toggleShowToken = () => {
    setShowToken((visible) => !visible);
  };

  return {
    tokenInput,
    showToken,
    tokenError,
    portError,
    handleTokenChange,
    handlePortChange,
    handleSubmit,
    handleDisconnect,
    toggleShowToken,
  };
}
