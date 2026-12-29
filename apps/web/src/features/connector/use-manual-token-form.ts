import { useState } from "react";
import type { SubmitEvent } from "react";
import type { ConnectorCredentials } from "@opencode-bazook/client-runtime/connector/credentials";
import { Redacted, Result } from "effect";
import { parseConnectorTokenInput } from "./commands.ts";
import type { UsePortInputController } from "./use-port-input.ts";

export interface UseManualTokenFormOptions {
  readonly portInput: UsePortInputController;
  readonly authenticate: (credentials: ConnectorCredentials) => void;
  readonly disconnect: () => void;
}

export function useManualTokenForm(options: UseManualTokenFormOptions) {
  const { portInput, authenticate, disconnect } = options;
  const [tokenInput, setTokenInput] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [tokenError, setTokenError] = useState<string | undefined>(undefined);

  const portError = portInput.localPortError;

  const handleTokenChange = (value: string) => {
    setTokenInput(value);
    setTokenError(undefined);
  };

  const handlePortChange = (value: string) => {
    portInput.change(value);
  };

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsedPort = portInput.validate();
    if (Result.isFailure(parsedPort)) {
      return;
    }
    const parsedToken = parseConnectorTokenInput(tokenInput);
    if (!parsedToken.ok) {
      setTokenError(parsedToken.message);
      return;
    }
    setTokenError(undefined);
    authenticate({
      token: Redacted.make(parsedToken.token),
      port: parsedPort.success,
    });
  };

  const handleDisconnect = () => {
    setTokenInput("");
    setShowToken(false);
    setTokenError(undefined);
    portInput.clearError();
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
