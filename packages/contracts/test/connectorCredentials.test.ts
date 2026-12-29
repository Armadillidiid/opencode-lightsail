import { describe, expect, it } from "vitest";
import { Option, Redacted, Result, Schema } from "effect";
import {
  ConnectorCredentialsSchema,
  decodeConnectorFragment,
  encodeConnectorFragment,
  normalizeOrigin,
  parseConnectorPortInput,
  parseConnectorPortString,
  parseConnectorTokenString,
  parseOriginList,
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

  it("parses canonical port and token strings", () => {
    expect(Option.getOrUndefined(parseConnectorPortString("1"))).toBe(1);
    expect(Option.getOrUndefined(parseConnectorPortString("65535"))).toBe(
      65535,
    );
    for (const invalid of ["", "0", "080", "65536", "-1", "12.5", " 80 "]) {
      expect(Option.isNone(parseConnectorPortString(invalid))).toBe(true);
    }
    expect(Option.getOrUndefined(parseConnectorTokenString(token))).toBe(token);
    for (const invalid of ["", "bad token", "bad/token"]) {
      expect(Option.isNone(parseConnectorTokenString(invalid))).toBe(true);
    }
  });

  it("normalizes and parses explicit origin lists", () => {
    expect(normalizeOrigin("https://App.Example.com/")).toBe(
      "https://app.example.com",
    );
    expect(normalizeOrigin("https://app.example.com/path")).toBeUndefined();
    expect(normalizeOrigin(" * ")).toBeUndefined();

    const parsed = parseOriginList(
      " https://Dev.Example.com/ , http://localhost:5173,http://localhost:5173 ",
    );
    expect(Result.isSuccess(parsed)).toBe(true);
    if (Result.isSuccess(parsed)) {
      expect(parsed.success).toEqual([
        "https://dev.example.com",
        "http://localhost:5173",
      ]);
    }
    const empty = parseOriginList("");
    expect(Result.isSuccess(empty)).toBe(true);
    if (Result.isSuccess(empty)) {
      expect(empty.success).toEqual([]);
    }
    for (const invalid of [
      " ",
      "*",
      "https://a.example/path",
      "https://a.example,,http://b.example",
    ]) {
      const result = parseOriginList(invalid);
      expect(Result.isFailure(result)).toBe(true);
    }
  });

  it("parses shared operator port input canonically", () => {
    for (const [value, expected] of [
      ["1", 1],
      [" 65535 ", 65535],
      ["48456", 48456],
    ] as const) {
      const parsed = parseConnectorPortInput(value);
      expect(Result.isSuccess(parsed)).toBe(true);
      if (Result.isSuccess(parsed)) {
        expect(parsed.success).toBe(expected);
      }
    }

    const empty = parseConnectorPortInput("  ");
    expect(Result.isFailure(empty)).toBe(true);
    if (Result.isFailure(empty)) {
      expect(empty.failure.reason).toBe("empty");
    }

    for (const value of [
      "0",
      "00",
      "080",
      "048456",
      "65536",
      "-1",
      "12.5",
      "abc",
      "12e3",
    ]) {
      const parsed = parseConnectorPortInput(value);
      expect(Result.isFailure(parsed)).toBe(true);
      if (Result.isFailure(parsed)) {
        expect(parsed.failure.reason).toBe("invalid");
        expect(parsed.failure.message).toContain("1 and 65535");
      }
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
