import { useMemo, useState } from "react";
import {
  clearPortInputError,
  changePortInput,
  initialPortInputState,
  rejectPortInput,
  syncPortInputWithActivePort,
  type PortInputState,
} from "./port-input-state.ts";
import { parseConnectorPortInput, type PortInputResult } from "./commands.ts";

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
    if (!parsedPort.ok) {
      setState((current) => rejectPortInput(current, parsedPort.message));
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
