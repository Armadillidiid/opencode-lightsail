import { Cause, Redactable, Redacted } from "effect";
import { Headers, UrlParams } from "effect/http";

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

const SensitiveExactFieldNames = ["key", "sig"] as const;

const SensitiveFieldKeywordSource =
  "authorization|cookie|token|secret|password|credential|api[-_]?key|auth[-_]?key|access[-_]?key(?:[-_]?id)?|private[-_]?key|signature";

const SensitiveFieldNameSource = `[A-Za-z0-9_-]*(?:${SensitiveFieldKeywordSource})[A-Za-z0-9_-]*`;

const SensitiveExactFieldNameSource = SensitiveExactFieldNames.join("|");

/** Structured log field names whose values are always redacted. */
export const RedactedLogFieldNames: ReadonlyArray<string | RegExp> = [
  ...SensitiveExactFieldNames,
  new RegExp(SensitiveFieldKeywordSource, "i"),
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

const SensitiveFieldPattern = new RegExp(
  `\\b(${SensitiveFieldNameSource}|${SensitiveExactFieldNameSource})\\b["']?(\\s*[:=]\\s*)(?:"(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'|[^\\s,;&}]+)`,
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
