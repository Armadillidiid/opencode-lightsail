import { describe, expect, it } from "vitest";
import { Redacted, Result, Schema } from "effect";
import {
  ConnectorCredentialsSchema,
  decodeConnectorFragment,
  encodeConnectorFragment,
} from "../src/index.ts";

const token = "B".repeat(43);
const port = 48456;

describe("connector credential codec", () => {
  it("round-trips credentials through the shared fragment codec", () => {
    const fragment = encodeConnectorFragment({
      token: Redacted.make(token),
      port,
    });
    expect(fragment).toBe("#token=" + token + "&port=" + port);

    const decoded = decodeConnectorFragment(fragment);
    expect(Result.isSuccess(decoded)).toBe(true);
    if (Result.isSuccess(decoded)) {
      expect(Redacted.value(decoded.success.token)).toBe(token);
      expect(decoded.success.port).toBe(port);
    }
  });

  it("uses the same schema for decoded credentials", () => {
    const decoded = decodeConnectorFragment(
      "#token=" + token + "&port=" + port,
    );
    expect(Result.isSuccess(decoded)).toBe(true);
    if (Result.isSuccess(decoded)) {
      const encoded = Schema.encodeSync(ConnectorCredentialsSchema)(
        decoded.success,
      );
      expect(encoded).toEqual({ token, port });
    }
  });

  it("rejects missing, malformed, invalid-token, and invalid-port fragments", () => {
    const cases: ReadonlyArray<
      readonly [
        string,
        (
          | "missing-fragment"
          | "malformed-fragment"
          | "invalid-token"
          | "invalid-port"
        ),
      ]
    > = [
      ["", "missing-fragment"],
      ["#port=" + port, "malformed-fragment"],
      ["#port=" + port + "&token=" + token, "malformed-fragment"],
      ["#token=" + token + "&extra=1", "malformed-fragment"],
      ["#token=bad/token&port=" + port, "invalid-token"],
      ["#token=" + token + "&port=080", "invalid-port"],
      ["#token=" + token + "&port=70000", "invalid-port"],
    ];
    for (const [hash, reason] of cases) {
      const decoded = decodeConnectorFragment(hash);
      expect(Result.isFailure(decoded)).toBe(true);
      if (Result.isFailure(decoded)) {
        expect(decoded.failure.reason).toBe(reason);
      }
    }
  });
});
