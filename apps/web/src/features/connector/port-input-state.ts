import { defaultConnectorPort } from "./commands.ts";

export interface PortInputState {
  readonly input: string;
  readonly localError: string | undefined;
  readonly syncedActivePort: number | undefined;
}

export const initialPortInputState: PortInputState = {
  input: String(defaultConnectorPort),
  localError: undefined,
  syncedActivePort: undefined,
};

export const syncPortInputWithActivePort = (
  state: PortInputState,
  activePort: number | undefined,
): PortInputState => {
  if (activePort === undefined || activePort === state.syncedActivePort) {
    return state;
  }
  return {
    input: String(activePort),
    localError: undefined,
    syncedActivePort: activePort,
  };
};

export const changePortInput = (
  state: PortInputState,
  value: string,
): PortInputState => ({
  ...state,
  input: value,
  localError: undefined,
});

export const rejectPortInput = (
  state: PortInputState,
  message: string,
): PortInputState => ({
  ...state,
  localError: message,
});

export const clearPortInputError = (state: PortInputState): PortInputState =>
  state.localError === undefined ? state : { ...state, localError: undefined };
