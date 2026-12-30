import { useMemo, useState } from "react";
import { Result } from "effect";
import {
  clearPortInputError,
  changePortInput,
  initialPortInputState,
  rejectPortInput,
  syncPortInputWithActivePort,
  type PortInputState,
} from "./port-input-state.ts";
import type { ConnectorPortInputResult } from "@opencode-bazook/client-runtime/connector/credentials";
import { parseConnectorPortInput } from "./commands.ts";

export type PortInputResult = ConnectorPortInputResult;

export interface UsePortInputController {
  readonly portInput: string;
  readonly localPortError: string | undefined;
  readonly parsedPort: PortInputResult;
  readonly change: (value: string) => void;
  readonly clearError: () => void;
  readonly validate: () => PortInputResult;
  readonly syncActivePort: (activePort: number | undefined) => void;
}

export function usePortInput(): UsePortInputController {
  const [state, setState] = useState<PortInputState>(initialPortInputState);

  const parsedPort = useMemo(
    () => parseConnectorPortInput(state.input),
    [state.input],
  );

  const change = (value: string) => {
    setState((current) => changePortInput(current, value));
  };

  const clearError = () => {
    setState(clearPortInputError);
  };

  const validate = (): PortInputResult => {
    if (Result.isFailure(parsedPort)) {
      setState((current) =>
        rejectPortInput(current, parsedPort.failure.message),
      );
      return parsedPort;
    }
    setState(clearPortInputError);
    return parsedPort;
  };

  const syncActivePort = (activePort: number | undefined) => {
    const synced = syncPortInputWithActivePort(state, activePort);
    if (synced !== state) {
      setState(synced);
    }
  };

  return {
    portInput: state.input,
    localPortError: state.localError,
    parsedPort,
    change,
    clearError,
    validate,
    syncActivePort,
  };
}
