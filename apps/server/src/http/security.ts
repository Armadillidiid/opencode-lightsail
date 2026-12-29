import { Effect, Layer, Option } from "effect";
import {
  ConnectorForbidden,
  type ConnectorForbiddenReason,
  ConnectorInvalidRequest,
} from "@opencode-bazook/contracts";
import {
  Headers,
  HttpEffect,
  HttpMiddleware,
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
} from "effect/http";
import { createErrorResponseLogger } from "./logging.ts";

export const AllowedMethods = ["GET", "POST", "DELETE", "OPTIONS"] as const;

export const AllowedHeaders = ["authorization", "content-type"] as const;

export const CorsMaxAgeSeconds = 600;

export const PrivateNetworkHeader = "access-control-allow-private-network";

export const allowedHostsForBind = (
  host: string,
  port: number,
): ReadonlyArray<string> => {
  const bindHost = host.includes(":") ? `[${host}]` : host;
  return [`${bindHost}:${port}`, `localhost:${port}`];
};

export interface ConnectorSecurityPolicy {
  readonly allowedHosts: ReadonlyArray<string>;
  readonly allowedOrigins: ReadonlyArray<string>;
}

export const makeConnectorSecurityPolicy = (options: {
  readonly host: string;
  readonly port: number;
  readonly allowedOrigins: ReadonlyArray<string>;
}): ConnectorSecurityPolicy => ({
  allowedHosts: allowedHostsForBind(options.host, options.port),
  allowedOrigins: [...new Set(options.allowedOrigins)],
});

const forbidden = (
  reason: ConnectorForbiddenReason,
  message: string,
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerRespondable.toResponse(new ConnectorForbidden({ message, reason }));

const invalidRequest = (
  kind: string,
  message: string,
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.schemaJson(ConnectorInvalidRequest)(
    new ConnectorInvalidRequest({ kind, message }),
    { status: 400 },
  ).pipe(Effect.orDie);

const sourceRequestTarget = (source: object): string | undefined => {
  if (!("url" in source) || typeof source.url !== "string") {
    return undefined;
  }
  return source.url;
};

/**
 * Standard Web Requests expose their target through the request abstraction,
 * while Node server requests retain the unnormalized target (including
 * absolute-form and malformed targets) on the platform source.
 */
const rawRequestTarget = (
  request: HttpServerRequest.HttpServerRequest,
): string => {
  if (request.source instanceof globalThis.Request) {
    return request.url;
  }
  return sourceRequestTarget(request.source) ?? request.url;
};

const forbiddenDecodedCharacters = /[\\/;#?]/;

const hasControlCharacter = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
};

/**
 * Upper bound on repeated percent-decoding checks per path segment. Routers
 * and intermediaries may decode more than once, so single-, double-, and
 * deeper-encoded traversal sequences must be rejected before routing.
 */
const MaxPathSegmentDecodePasses = 3;

const decodePathSegment = (segment: string): string | undefined => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
};

const malformedPathSegment = (segment: string): boolean => {
  let decoded = segment;
  for (let pass = 0; pass < MaxPathSegmentDecodePasses; pass += 1) {
    if (
      decoded === "." ||
      decoded === ".." ||
      forbiddenDecodedCharacters.test(decoded) ||
      hasControlCharacter(decoded)
    ) {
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
  // Still encoded after the pass limit: reject instead of letting a deeper
  // encoding reach the router.
  return true;
};

export const isMalformedRawRequestTarget = (rawTarget: string): boolean => {
  if (!rawTarget.startsWith("/") || rawTarget.startsWith("//")) {
    return true;
  }
  if (/[#\\;]/.test(rawTarget)) {
    return true;
  }
  const queryIndex = rawTarget.indexOf("?");
  const rawPath =
    queryIndex === -1 ? rawTarget : rawTarget.slice(0, queryIndex);
  if (rawPath.includes("//")) {
    return true;
  }
  return rawPath.split("/").some(malformedPathSegment);
};

const crossSiteOrSameSite = (
  request: HttpServerRequest.HttpServerRequest,
): boolean => {
  const site = header(request, "sec-fetch-site")?.trim().toLowerCase();
  return site === "cross-site" || site === "same-site";
};

const navigationRequest = (
  request: HttpServerRequest.HttpServerRequest,
): boolean =>
  header(request, "sec-fetch-mode")?.trim().toLowerCase() === "navigate";

const header = (
  request: HttpServerRequest.HttpServerRequest,
  name: string,
): string | undefined =>
  Option.getOrUndefined(Headers.get(request.headers, name));

const isPrivateNetworkRequest = (
  request: HttpServerRequest.HttpServerRequest,
): boolean =>
  header(request, "access-control-request-private-network")
    ?.trim()
    .toLowerCase() === "true";

export const createSecurityMiddleware =
  (policy: ConnectorSecurityPolicy) =>
  <E, R>(
    httpApp: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ): Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    E,
    R | HttpServerRequest.HttpServerRequest
  > => {
    const allowedHosts = new Set(
      policy.allowedHosts.map((host) => host.toLowerCase()),
    );
    const allowedOrigins = new Set(policy.allowedOrigins);
    const cors = HttpMiddleware.cors({
      allowedOrigins: policy.allowedOrigins,
      allowedMethods: [...AllowedMethods],
      allowedHeaders: [...AllowedHeaders],
      credentials: false,
      maxAge: CorsMaxAgeSeconds,
    });

    return Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;

      const host = header(request, "host");
      if (host === undefined || !allowedHosts.has(host.trim().toLowerCase())) {
        return yield* forbidden("host_not_allowed", "Host not allowed");
      }

      const origin = header(request, "origin");
      if (origin !== undefined && !allowedOrigins.has(origin)) {
        return yield* forbidden("origin_not_allowed", "Origin not allowed");
      }

      if (isMalformedRawRequestTarget(rawRequestTarget(request))) {
        return yield* invalidRequest(
          "malformed_target",
          "Malformed request target",
        );
      }

      if (crossSiteOrSameSite(request) && navigationRequest(request)) {
        return yield* forbidden(
          "request_site_not_allowed",
          "Request site not allowed",
        );
      }

      if (origin === undefined) {
        return yield* httpApp;
      }

      yield* HttpEffect.appendPreResponseHandler((request, response) =>
        Effect.succeed(
          isPrivateNetworkRequest(request)
            ? HttpServerResponse.setHeader(
                response,
                PrivateNetworkHeader,
                "true",
              )
            : response,
        ),
      );

      return yield* cors(httpApp);
    });
  };

export const makeConnectorSecurityLayer = (
  policy: ConnectorSecurityPolicy,
): Layer.Layer<never, never, HttpRouter.HttpRouter> =>
  HttpRouter.middleware(
    <E, R>(
      httpApp: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
    ) => createErrorResponseLogger(createSecurityMiddleware(policy)(httpApp)),
    { global: true },
  );
