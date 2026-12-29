import {
  Cause,
  Effect,
  Exit,
  Formatter,
  Layer,
  Logger,
  References,
} from "effect";
import {
  Headers,
  HttpServerError,
  HttpServerRequest,
  HttpServerResponse,
  UrlParams,
} from "effect/http";
import {
  RedactedHeaderNames,
  RedactedUrlParamNames,
  redactLogAnnotations,
  redactLogText,
  redactLogValue,
} from "../redaction.ts";

/**
 * Redact a Cause before logging it. Causes without credentials keep their
 * original structure; changed causes preserve the redacted rendered text.
 */
export const redactLogCause = <E>(cause: Cause.Cause<E>): Cause.Cause<E> => {
  if (cause.reasons.length === 0 || Cause.hasInterruptsOnly(cause)) {
    return cause;
  }
  const pretty = Cause.pretty(cause);
  const redacted = redactLogText(pretty);
  return redacted === pretty ? cause : Cause.die(new Error(redacted));
};

/**
 * Formatter that redacts messages, causes, and annotations before rendering.
 */
export const redactedLogFormatter: Logger.Logger<unknown, string> = Logger.make(
  (options) => {
    const messages = Array.isArray(options.message)
      ? options.message.map((message) => redactLogValue(message))
      : [redactLogValue(options.message)];
    const annotations = redactLogAnnotations(
      options.fiber.getRef(References.CurrentLogAnnotations),
    );
    const cause =
      options.cause.reasons.length > 0
        ? redactLogText(Cause.pretty(options.cause))
        : undefined;
    return Formatter.format({
      timestamp: options.date.toISOString(),
      level: options.logLevel.toUpperCase(),
      message: messages.length === 1 ? messages[0] : messages,
      ...(cause === undefined ? {} : { cause }),
      ...(Object.keys(annotations).length > 0 ? { annotations } : {}),
    });
  },
);

/**
 * Production connector logger: redacts secrets from structured logs and causes
 * and writes every log line to stderr so stdout stays handoff-only.
 */
export const RedactedLoggerLive = Logger.layer(
  [Logger.withConsoleError(redactedLogFormatter)],
  { mergeWithExisting: false },
);

/** Context layer for request URL redaction. */
export const UrlRedactionLive = Layer.succeed(
  UrlParams.CurrentRedactedNames,
  RedactedUrlParamNames,
);

/** Context layer for header redaction, including proxy credentials. */
export const HeaderRedactionLive = Layer.succeed(
  Headers.CurrentRedactedNames,
  RedactedHeaderNames,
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
      const url = redactLogText(
        UrlParams.redactUrl(request.url, yield* UrlParams.CurrentRedactedNames),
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
