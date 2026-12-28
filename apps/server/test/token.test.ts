import { assert, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { ConnectorUnauthorized } from "@opencode-bazook/contracts";
import { unauthorizedMessage } from "../src/auth/middleware.ts";
import {
  ConnectorToken,
  generateToken,
  makeConnectorToken,
  parseBearerHeader,
  TokenBytes,
  tokensEqualTimingSafe,
  verifyBearerHeader,
  verifyCredential,
} from "../src/auth/token.ts";

it.effect("generates at least 256 bits of random token material", () =>
  Effect.sync(() => {
    const token = Redacted.value(generateToken());
    const bytes = Buffer.from(token, "base64url");

    assert.isAtLeast(TokenBytes, 32);
    assert.isTrue(bytes.length >= 32);

    const other = Redacted.value(generateToken());
    assert.notStrictEqual(token, other);
  }),
);

it.effect("parses strict single Bearer credentials", () =>
  Effect.sync(() => {
    const valid = [
      { header: "Bearer abc", expected: "abc" },
      { header: "  bearer abc  ", expected: "abc" },
      { header: "BEARER   abc", expected: "abc" },
      { header: "Bearer token-with-tabs_123", expected: "token-with-tabs_123" },
    ] as const;

    for (const { header, expected } of valid) {
      assert.strictEqual(parseBearerHeader(header), expected);
    }

    const invalid = [
      undefined,
      "",
      "   ",
      "Bearer",
      "Bearer ",
      "Bearer    ",
      "Basic abc",
      "Token abc",
      "Bearer abc def",
      "Bearer abc, Bearer abc",
      "Bearer abc\tdef",
    ];

    for (const header of invalid) {
      assert.isUndefined(parseBearerHeader(header));
    }
  }),
);

it.effect("verifies credentials with timing-safe comparison", () =>
  Effect.sync(() => {
    const token = generateToken();
    const value = Redacted.value(token);

    assert.isTrue(verifyCredential(Redacted.make(value), token));
    assert.isTrue(verifyBearerHeader(`Bearer ${value}`, token));
    assert.isTrue(verifyBearerHeader(`  bearer   ${value}  `, token));
    assert.isTrue(tokensEqualTimingSafe(value, value));

    assert.isFalse(verifyCredential(Redacted.make("wrong"), token));
    assert.isFalse(verifyCredential(Redacted.make(""), token));
    assert.isFalse(verifyCredential(Redacted.make("   "), token));
    assert.isFalse(verifyCredential(Redacted.make(`${value} extra`), token));
    assert.isFalse(verifyBearerHeader(`Bearer ${value} extra`, token));
    assert.isFalse(verifyBearerHeader(undefined, token));
    assert.isFalse(tokensEqualTimingSafe("", ""));
    assert.isFalse(tokensEqualTimingSafe(value, ""));
  }),
);

it.effect("service exposes a redacted token and verifies credentials", () =>
  Effect.gen(function* () {
    const token = yield* ConnectorToken;
    const value = Redacted.value(token.token);

    assert.isTrue(token.verify(Redacted.make(value)));
    assert.isFalse(token.verify(Redacted.make("wrong-token")));

    const provided = makeConnectorToken("provided-token");
    assert.isTrue(provided.verify(Redacted.make("provided-token")));
    assert.isFalse(provided.verify(Redacted.make("other-token")));
  }).pipe(Effect.provide(ConnectorToken.layer)),
);

it.effect("failure messages do not echo tokens", () =>
  Effect.sync(() => {
    const expected = Redacted.value(generateToken());
    const wrong = "wrong-token";
    const error = new ConnectorUnauthorized({ message: unauthorizedMessage });

    assert.notInclude(error.message, expected);
    assert.notInclude(error.message, wrong);
    assert.isFalse(
      verifyBearerHeader(`Bearer ${wrong}`, Redacted.make(expected)),
    );
  }),
);
