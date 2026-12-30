import { Cause, Formatter, Layer, Logger, References } from "effect";
import { Headers, UrlParams } from "effect/http";
import {
  RedactedHeaderNames,
  RedactedUrlParamNames,
  redactLogAnnotations,
  redactLogText,
  redactLogValue,
} from "../redaction.ts";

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
