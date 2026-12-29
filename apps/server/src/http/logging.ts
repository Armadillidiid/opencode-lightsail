import {
  Cause,
  Effect,
  Exit,
  Formatter,
  Layer,
  Logger,
  Redacted,
  Redactable,
  References,
} from "effect";
import {
  Headers,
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

/** Header names whose values are redacted from headers and structured logs. */
export const RedactedHeaderNames: ReadonlyArray<string | RegExp> = [
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-amz-security-token",
];

/** Structured log field names whose values are always redacted. */
export const RedactedLogFieldNames: ReadonlyArray<string | RegExp> = [
  "key",
  "sig",
  /authorization|cookie|token|secret|password|credential|api[-_]?key|auth[-_]?key|access[-_]?key|private[-_]?key|signature/i,
];

/** Whether a field name looks credential- or secret-like. */
export const isSensitiveFieldName = (name: string): boolean =>
  Headers.isRedactedName(name, RedactedLogFieldNames);

const RedactedValue = "REDACTED";

const HeaderCredentialPattern =
  /\b((?:proxy[-_])?authorization|cookie|set[-_]?cookie)\b["']?(\s*[:=]\s*)(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\r\n]+)/gi;

const BearerCredentialPattern = /\b(Bearer|Basic)\s+[^\s,;"'}\]]+/gi;

const AwsAccessKeyPattern =
  /\b(?:AKIA|ASIA|AIDA|AROA|AIPA|ANPA|ANVA|ASCA)[A-Z0-9]{16}\b/g;

const SensitiveFieldNameSource =
  "[A-Za-z0-9_-]*(?:authorization|cookie|token|secret|password|credential|api[-_]?key|auth[-_]?key|access[-_]?key(?:[-_]?id)?|private[-_]?key|signature)[A-Za-z0-9_-]*";

const SensitiveFieldPattern = new RegExp(
  `\\b(${SensitiveFieldNameSource}|key|sig)\\b["']?(\\s*[:=]\\s*)(?:"(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'|[^\\s,;&}]+)`,
  "gi",
);

/**
 * Redact credential headers, bearer/basic schemes, credential field values,
 * and credential query parameters from arbitrary log text or error messages.
 */
export const redactLogText = (text: string): string =>
  UrlParams.redactUrl(text, RedactedUrlParamNames)
    .replace(
      HeaderCredentialPattern,
      (_match, name: string, separator: string) =>
        `${name}${separator}${RedactedValue}`,
    )
    .replace(
      BearerCredentialPattern,
      (_match, scheme: string) => `${scheme} ${RedactedValue}`,
    )
    .replace(AwsAccessKeyPattern, RedactedValue)
    .replace(
      SensitiveFieldPattern,
      (_match, name: string, separator: string) =>
        `${name}${separator}${RedactedValue}`,
    );

const redactKeyValue = (
  key: string,
  value: unknown,
  seen: WeakSet<object>,
): unknown =>
  Headers.isRedactedName(key, RedactedLogFieldNames)
    ? RedactedValue
    : redactLogValue(value, seen);

/**
 * Recursively redact structured log values, including nested objects, arrays,
 * maps, sets, Redacted wrappers, errors, and causes.
 */
export const redactLogValue = (
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
): unknown => {
  if (typeof value === "string") {
    return redactLogText(value);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (Redacted.isRedacted(value)) {
    return RedactedValue;
  }
  if (Cause.isCause(value)) {
    return redactLogText(Cause.pretty(value));
  }
  if (value instanceof Error) {
    return `${value.name}: ${redactLogText(value.message)}`;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (seen.has(value)) {
    return "[Circular]";
  }
  seen.add(value);
  if (Redactable.isRedactable(value)) {
    const redacted = Redactable.redact(value);
    if (redacted !== value) {
      return redactLogValue(redacted, seen);
    }
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactLogValue(item, seen));
  }
  if (value instanceof Set) {
    return [...value].map((item) => redactLogValue(item, seen));
  }
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of value) {
      const name = String(key);
      out[name] = redactKeyValue(name, item, seen);
    }
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = redactKeyValue(key, item, seen);
  }
  return out;
};

/** Redact structured log annotations by field name and value. */
export const redactLogAnnotations = (
  annotations: Readonly<Record<string, unknown>>,
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  const seen = new WeakSet<object>();
  for (const [key, value] of Object.entries(annotations)) {
    out[key] = redactKeyValue(key, value, seen);
  }
  return out;
};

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
