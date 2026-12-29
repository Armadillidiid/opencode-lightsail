import { describe, expect, it } from "vitest";
import {
  changePortInput,
  clearPortInputError,
  initialPortInputState,
  rejectPortInput,
  syncPortInputWithActivePort,
} from "./port-input-state.ts";

describe("port input state", () => {
  it("seeds the default port", () => {
    expect(initialPortInputState).toEqual({
      input: "48456",
      localError: undefined,
      syncedActivePort: undefined,
    });
  });

  it("syncs the input when the connector state settles on a new port", () => {
    const withError = rejectPortInput(
      changePortInput(initialPortInputState, "50000"),
      "Port must be a whole number between 1 and 65535.",
    );
    const synced = syncPortInputWithActivePort(withError, 5000);
    expect(synced).toEqual({
      input: "5000",
      localError: undefined,
      syncedActivePort: 5000,
    });
    expect(syncPortInputWithActivePort(synced, 5000)).toBe(synced);
    expect(syncPortInputWithActivePort(synced, undefined)).toBe(synced);
  });

  it("clears local errors when the input changes or is dismissed", () => {
    const rejected = rejectPortInput(initialPortInputState, "bad port");
    const changed = changePortInput(rejected, "5000");
    expect(changed).toEqual({
      input: "5000",
      localError: undefined,
      syncedActivePort: undefined,
    });
    expect(clearPortInputError(changed)).toBe(changed);
    expect(clearPortInputError(rejected).localError).toBe(undefined);
  });
});
