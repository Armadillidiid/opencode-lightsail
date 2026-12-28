import {
  Api,
  ConnectorAuth,
  ConnectorDescriptor,
  ConnectorForbidden,
  ConnectorInvalidRequest,
  Health,
  ConnectorUnauthorized,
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

export type ConnectorDescriptorType = typeof ConnectorDescriptor.Type;
export type ConnectorHealthType = typeof Health.Type;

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
  },
) {}

export type ConnectorClientError =
  | ConnectorUnauthorized
  | ConnectorForbidden
  | ConnectorInvalidRequest
  | ConnectorUnreachable
  | ConnectorTimeout
  | ConnectorProtocolError;

const layerConnectorAuth = (token: Redacted.Redacted<string>) =>
  HttpApiMiddleware.layerClient(ConnectorAuth, ({ next, request }) =>
    next(HttpClientRequest.bearerToken(request, Redacted.value(token))),
  );

const timeoutError = (): ConnectorTimeout =>
  new ConnectorTimeout({ message: "Connector request timed out" });

const classifyError = (error: unknown): ConnectorClientError => {
  if (
    error instanceof ConnectorUnauthorized ||
    error instanceof ConnectorForbidden ||
    error instanceof ConnectorInvalidRequest ||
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
          });
        }
        if (status === 403) {
          return new ConnectorForbidden({
            message: "Connector rejected the request",
          });
        }
        return new ConnectorProtocolError({
          message: `Connector returned unexpected status ${status}`,
        });
      }
      case "DecodeError":
      case "EmptyBodyError":
      case "EncodeError":
      case "InvalidUrlError":
        return new ConnectorProtocolError({
          message: "Connector response could not be decoded",
        });
    }
  }
  if (Schema.isSchemaError(error)) {
    return new ConnectorProtocolError({
      message: "Connector response did not match the contract",
    });
  }
  return new ConnectorProtocolError({
    message: "Connector request failed",
  });
};

export interface ConnectorHttpShape {
  readonly describe: () => Effect.Effect<
    ConnectorDescriptorType,
    ConnectorClientError
  >;
  readonly health: () => Effect.Effect<
    ConnectorHealthType,
    ConnectorClientError
  >;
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
