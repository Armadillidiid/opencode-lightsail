import {
  Api,
  ConnectorAuth,
  ConnectorForbidden,
  ConnectorInvalidRequest,
  ConnectorUnauthorized,
  type ConnectorDescriptor,
  type Health,
} from "@opencode-bazook/contracts";
import {
  Cause,
  Context,
  Duration,
  Effect,
  Layer,
  Redacted,
  Schema,
} from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
} from "effect/http";
import { HttpApiClient, HttpApiMiddleware } from "effect/http-api";

export {
  ConnectorForbidden,
  ConnectorInvalidRequest,
  ConnectorUnauthorized,
} from "@opencode-bazook/contracts";

export const DefaultConnectorTimeout = Duration.seconds(5);

export class ConnectorUnreachable extends Schema.TaggedError<ConnectorUnreachable>()(
  "ConnectorUnreachable",
  {
    message: Schema.String,
  },
) {}

export class ConnectorTimeout extends Schema.TaggedError<ConnectorTimeout>()(
  "ConnectorTimeout",
  {
    message: Schema.String,
  },
) {}

export class ConnectorProtocolError extends Schema.TaggedError<ConnectorProtocolError>()(
  "ConnectorProtocolError",
  {
    message: Schema.String,
    status: Schema.optional(Schema.Int),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export type ConnectorContractError =
  | ConnectorUnauthorized
  | ConnectorForbidden
  | ConnectorInvalidRequest;

export type ConnectorClientError =
  | ConnectorContractError
  | ConnectorUnreachable
  | ConnectorTimeout
  | ConnectorProtocolError;

const DeclaredContractErrorClasses = [
  ConnectorUnauthorized,
  ConnectorForbidden,
  ConnectorInvalidRequest,
] as const;

const isDeclaredContractError = (
  error: unknown,
): error is ConnectorContractError =>
  DeclaredContractErrorClasses.some(
    (ErrorClass) => error instanceof ErrorClass,
  );

const layerConnectorAuth = (token: Redacted.Redacted<string>) =>
  HttpApiMiddleware.layerClient(ConnectorAuth, ({ next, request }) =>
    next(HttpClientRequest.bearerToken(request, Redacted.value(token))),
  );

const timeoutError = (): ConnectorTimeout =>
  new ConnectorTimeout({ message: "Connector request timed out" });

const protocolErrorCause = (error: unknown): string => {
  if (HttpClientError.isHttpClientError(error)) {
    return error.reason._tag;
  }
  if (Schema.isSchemaError(error)) {
    return "SchemaError";
  }
  if (error instanceof Error) {
    return error.name;
  }
  return typeof error;
};

const protocolError = (
  message: string,
  error: unknown,
  status?: number,
): ConnectorProtocolError =>
  new ConnectorProtocolError({
    message,
    ...(status === undefined ? {} : { status }),
    cause: protocolErrorCause(error),
  });

const classifyError = (error: unknown): ConnectorClientError => {
  if (isDeclaredContractError(error)) {
    return error;
  }
  if (
    error instanceof ConnectorUnreachable ||
    error instanceof ConnectorTimeout ||
    error instanceof ConnectorProtocolError
  ) {
    return error;
  }
  if (HttpClientError.isHttpClientError(error)) {
    const reason = error.reason;
    switch (reason._tag) {
      case "TransportError":
        if (Cause.isTimeoutError(reason.cause)) {
          return timeoutError();
        }
        return new ConnectorUnreachable({
          message: "Connector is unreachable",
        });
      case "StatusCodeError": {
        const status = reason.response.status;
        if (status === 401) {
          return new ConnectorUnauthorized({
            message: "Connector rejected the bearer token",
            reason: "invalid_credential",
          });
        }
        if (status === 403) {
          return new ConnectorForbidden({
            message: "Connector rejected the request",
            reason: "origin_not_allowed",
          });
        }
        return protocolError(
          `Connector returned unexpected status ${status}`,
          reason,
          status,
        );
      }
      case "DecodeError":
      case "EmptyBodyError":
      case "EncodeError":
      case "InvalidUrlError":
        return protocolError(
          "Connector response could not be decoded",
          reason,
          error.response?.status,
        );
    }
  }
  if (Schema.isSchemaError(error)) {
    return protocolError(
      "Connector response did not match the contract",
      error,
    );
  }
  return protocolError("Connector request failed", error);
};

export interface ConnectorHttpShape {
  readonly describe: () => Effect.Effect<
    ConnectorDescriptor,
    ConnectorClientError
  >;
  readonly health: () => Effect.Effect<Health, ConnectorClientError>;
}

export class ConnectorHttp extends Context.Service<
  ConnectorHttp,
  ConnectorHttpShape
>()("opencode-bazook/client-runtime/ConnectorHttp") {}

export interface ConnectorHttpOptions {
  readonly baseUrl: string | URL;
  readonly token: Redacted.Redacted<string>;
  readonly timeout?: Duration.Input;
  readonly fetch?: typeof globalThis.fetch;
}

const resolveBaseUrl = (baseUrl: string | URL): string => {
  const href = typeof baseUrl === "string" ? baseUrl : baseUrl.toString();
  return href.endsWith("/") ? href.slice(0, -1) : href;
};

export const layerConnectorHttp = (
  options: ConnectorHttpOptions,
): Layer.Layer<ConnectorHttp> => {
  const timeout = Duration.fromInputUnsafe(
    options.timeout ?? DefaultConnectorTimeout,
  );
  const requestInitLayer = Layer.succeed(FetchHttpClient.RequestInit, {
    credentials: "omit",
  });
  const fetchContextLayer = Layer.mergeAll(
    requestInitLayer,
    options.fetch === undefined
      ? Layer.empty
      : Layer.succeed(FetchHttpClient.Fetch, options.fetch),
  );
  const httpClientLayer = FetchHttpClient.layer.pipe(
    Layer.provide(fetchContextLayer),
  );
  const authLayer = layerConnectorAuth(options.token);

  return Layer.effect(
    ConnectorHttp,
    Effect.gen(function* () {
      const client = yield* HttpApiClient.make(Api, {
        baseUrl: resolveBaseUrl(options.baseUrl),
      });

      const run = <A, E>(effect: Effect.Effect<A, E>) =>
        effect.pipe(
          // Effect's FetchHttpClient propagates trace context in `b3` and
          // `traceparent` headers by default, which triggers a browser CORS
          // preflight for headers the connector intentionally does not allow.
          Effect.provideService(HttpClient.TracerPropagationEnabled, false),
          // Classify transport and contract failures before the timeout
          // boundary so the timeout result is emitted directly as
          // `ConnectorTimeout` instead of being reclassified.
          Effect.catch((error) => Effect.fail(classifyError(error))),
          // A single timeout bounds the whole request, including response
          // headers and body decoding.
          Effect.timeoutOrElse({
            duration: timeout,
            orElse: () => Effect.fail(timeoutError()),
          }),
        );

      const describe: ConnectorHttpShape["describe"] = Effect.fn(
        "ConnectorHttp.describe",
      )(() => run(client.connector.describe()));

      const health: ConnectorHttpShape["health"] = Effect.fn(
        "ConnectorHttp.health",
      )(() => run(client.health()));

      return { describe, health };
    }),
  ).pipe(Layer.provide(Layer.mergeAll(httpClientLayer, authLayer)));
};
