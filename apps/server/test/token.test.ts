import { assert, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { ConnectorUnauthorized } from "@opencode-bazook/contracts";
import { unauthorizedMessage } from "../src/auth/middleware.ts";
import {
  ConnectorToken,
  generateToken,
  makeConnectorToken,
  TokenBytes,
  tokensEqualTimingSafe,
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

it.effect("verifies credentials with timing-safe comparison", () =>
  Effect.sync(() => {
    const token = generateToken();
    const value = Redacted.value(token);

    assert.isTrue(verifyCredential(Redacted.make(value), token));
    assert.isTrue(tokensEqualTimingSafe(value, value));

    assert.isFalse(verifyCredential(Redacted.make("wrong"), token));
    assert.isFalse(verifyCredential(Redacted.make(""), token));
    assert.isFalse(verifyCredential(Redacted.make("   "), token));
    assert.isFalse(verifyCredential(Redacted.make(` ${value}`), token));
    assert.isFalse(verifyCredential(Redacted.make(`${value} `), token));
    assert.isFalse(verifyCredential(Redacted.make(`${value} extra`), token));
    assert.isFalse(tokensEqualTimingSafe("", ""));
    assert.isFalse(tokensEqualTimingSafe(value, ""));
  }),
);

it.effect("token service verifies credentials without exposing the token", () =>
  Effect.gen(function* () {
    const service = yield* ConnectorToken;

    assert.isTrue(service.verify(Redacted.make("provided-token")));
    assert.isFalse(service.verify(Redacted.make("wrong-token")));

    const provided = makeConnectorToken("provided-token");
    assert.isTrue(provided.verify(Redacted.make("provided-token")));
    assert.isFalse(provided.verify(Redacted.make("other-token")));
  }).pipe(Effect.provide(ConnectorToken.layerOf("provided-token"))),
);

it.effect("failure messages do not echo tokens", () =>
  Effect.sync(() => {
    const expected = Redacted.value(generateToken());
    const wrong = "wrong-token";
    const error = new ConnectorUnauthorized({
      message: unauthorizedMessage,
      reason: "invalid_credential",
    });

    assert.notInclude(error.message, expected);
    assert.notInclude(error.message, wrong);
    assert.isFalse(
      verifyCredential(Redacted.make(wrong), Redacted.make(expected)),
    );
  }),
);
