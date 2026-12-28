import { assert, describe, it } from "@effect/vitest";
import { Cause, Effect, Redacted } from "effect";
import { TestConsole } from "effect/testing";
import {
  redactLogAnnotations,
  redactLogCause,
  redactLogText,
  redactLogValue,
  RedactedLoggerLive,
} from "../src/http/logging.ts";

describe("Log redaction", () => {
  it("redacts credential headers, bearer schemes, fields, and URL query values from text", () => {
    const text = [
      "authorization: Bearer unique-auth-token",
      "proxy-authorization: Basic unique-proxy-token",
      "cookie: session=unique-cookie-token; theme=dark",
      "GET https://example.test/items?token=unique-query-token&api_key=unique-api-key&page=2",
      "password=unique-password",
    ].join("\n");

    const redacted = redactLogText(text);

    assert.notInclude(redacted, "unique-auth-token");
    assert.notInclude(redacted, "unique-proxy-token");
    assert.notInclude(redacted, "unique-cookie-token");
    assert.notInclude(redacted, "unique-query-token");
    assert.notInclude(redacted, "unique-api-key");
    assert.notInclude(redacted, "unique-password");
    assert.include(redacted, "REDACTED");
    assert.include(redacted, "page=2");
  });

  it("redacts structured fields, wrapped secrets, and causes", () => {
    const secret = "unique-structured-secret";
    const value = redactLogValue({
      authorization: `Bearer ${secret}`,
      proxyAuthorization: `Bearer ${secret}`,
      cookie: `session=${secret}`,
      token: secret,
      secretValue: Redacted.make(secret),
      safe: "visible",
      nested: {
        refreshToken: secret,
        url: `/x?token=${secret}&port=1`,
      },
    });
    const serialized = JSON.stringify(value);

    assert.notInclude(serialized, secret);
    assert.include(serialized, "visible");
    assert.include(serialized, "port=1");

    const annotations = redactLogAnnotations({
      authorization: secret,
      "http.url": `/x?api_key=${secret}`,
      route: "/x",
    });
    const serializedAnnotations = JSON.stringify(annotations);
    assert.notInclude(serializedAnnotations, secret);
    assert.include(serializedAnnotations, "/x");

    const cause = redactLogCause(
      Cause.fail(
        new Error(`failed with Bearer ${secret} at /x?token=${secret}`),
      ),
    );
    const pretty = Cause.pretty(cause);
    assert.notInclude(pretty, secret);
    assert.include(pretty, "REDACTED");
  });

  it.effect(
    "redacts structured annotations and causes emitted by the production logger",
    () =>
      Effect.gen(function* () {
        const token = "unique-request-log-token";
        yield* Effect.logError(
          "request failed",
          Cause.fail(
            new Error(
              `Authorization: Bearer ${token} at /connector?token=${token}&api_key=unique-query-key`,
            ),
          ),
        ).pipe(
          Effect.annotateLogs({
            authorization: `Bearer ${token}`,
            "proxy-authorization": `Basic ${token}`,
            cookie: `session=${token}`,
            "http.url": `/connector?token=${token}&port=48456`,
            token,
            safe: "visible",
          }),
          Effect.provide(RedactedLoggerLive),
        );

        const lines = yield* TestConsole.errorLines;
        const output = lines.map((line) => String(line)).join("\n");

        assert.include(output, "request failed");
        assert.include(output, "visible");
        assert.notInclude(output, token);
        assert.notInclude(output, "unique-query-key");
      }).pipe(Effect.provide(TestConsole.layer)),
  );
});
