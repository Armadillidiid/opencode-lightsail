import { Effect, Exit, Layer } from "effect";
import {
  HttpServerError,
  HttpServerRequest,
  HttpServerResponse,
  UrlParams,
} from "effect/http";

/**
 * Query parameter names redacted from request logs and error details.
 *
 * Effect's default list covers OpenTelemetry URL signatures. Extend it with
 * credential-style names so future query parameters cannot leak through logs.
 */
export const RedactedUrlParamNames: ReadonlyArray<string | RegExp> = [
  "X-Amz-Signature",
  "X-Amz-Credential",
  "X-Amz-Security-Token",
  "AWSAccessKeyId",
  "Signature",
  "sig",
  "X-Goog-Signature",
  "authorization",
  "token",
  "access_token",
  "refresh_token",
  "id_token",
  "api_key",
  "apikey",
  "key",
  "secret",
  "password",
  "code",
];

/** Context layer for request URL redaction. */
export const UrlRedactionLive = Layer.succeed(
  UrlParams.CurrentRedactedNames,
  RedactedUrlParamNames,
);

/**
 * Log failed responses (status >= 400) with method, redacted URL, and status.
 * Never log headers or cookies.
 */
export const createErrorResponseLogger = <E, R>(
  httpApp: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  E,
  R | HttpServerRequest.HttpServerRequest
> =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const exit = yield* Effect.exit(httpApp);
    const response = Exit.isSuccess(exit)
      ? exit.value
      : (yield* HttpServerError.causeResponse(exit.cause))[0];

    if (response.status >= 400) {
      const url = UrlParams.redactUrl(
        request.url,
        yield* UrlParams.CurrentRedactedNames,
      );
      yield* Effect.logError("request failed").pipe(
        Effect.annotateLogs({
          "http.method": request.method,
          "http.url": url,
          "http.status": response.status,
        }),
      );
    }

    if (Exit.isFailure(exit)) {
      return yield* Effect.failCause(exit.cause);
    }
    return response;
  });
