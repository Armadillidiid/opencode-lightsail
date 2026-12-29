import type { HttpServerRequest } from "effect/http";

export type RawRequestTargetReader = (
  request: HttpServerRequest.HttpServerRequest,
) => string;

const forbiddenTargetCharacters = /[#\\;]/;
const forbiddenDecodedCharacters = /[\\/;#?]/;
const MaxPathSegmentDecodePasses = 3;

interface ParsedRequestTarget {
  readonly rawPath: string;
  readonly pathSegments: readonly string[];
}

const hasControlCharacter = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
};

const decodePathSegment = (segment: string): string | undefined => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
};

const hasUnsafeDecodedForm = (value: string): boolean =>
  value === "." ||
  value === ".." ||
  forbiddenDecodedCharacters.test(value) ||
  hasControlCharacter(value);

/**
 * Parse an origin-form request target into its raw path and segments. Reject
 * absolute-form, authority-form, fragment, backslash, semicolon, and
 * duplicate-slash targets before routing.
 */
const parseRequestTarget = (
  rawTarget: string,
): ParsedRequestTarget | undefined => {
  if (!rawTarget.startsWith("/") || rawTarget.startsWith("//")) {
    return undefined;
  }
  if (forbiddenTargetCharacters.test(rawTarget)) {
    return undefined;
  }
  const queryIndex = rawTarget.indexOf("?");
  const rawPath =
    queryIndex === -1 ? rawTarget : rawTarget.slice(0, queryIndex);
  if (rawPath.includes("//")) {
    return undefined;
  }
  return { rawPath, pathSegments: rawPath.split("/") };
};

/**
 * Reject segments whose single-, double-, or deeper-encoded forms traverse
 * directories, contain separators or query delimiters, or include control
 * characters. A segment that is still encoded after the pass limit is
 * rejected rather than forwarded to the router.
 */
const isMalformedPathSegment = (segment: string): boolean => {
  let decoded = segment;
  for (let pass = 0; pass < MaxPathSegmentDecodePasses; pass += 1) {
    if (hasUnsafeDecodedForm(decoded)) {
      return true;
    }
    const next = decodePathSegment(decoded);
    if (next === undefined) {
      return true;
    }
    if (next === decoded) {
      return false;
    }
    decoded = next;
  }
  return true;
};

export const isMalformedRawRequestTarget = (rawTarget: string): boolean => {
  const target = parseRequestTarget(rawTarget);
  if (target === undefined) {
    return true;
  }
  return target.pathSegments.some(isMalformedPathSegment);
};
