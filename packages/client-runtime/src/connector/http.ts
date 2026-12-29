import {
  Api,
  ConnectorAuth,
  ConnectorForbidden,
  ConnectorInvalidRequest,
  ConnectorUnauthorized,
  SystemApi,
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

const makeFetchHttpClientLayer = (options: {
  readonly fetch?: typeof globalThis.fetch;
}) => {
  const requestInitLayer = Layer.succeed(FetchHttpClient.RequestInit, {
    credentials: "omit",
  });
  const fetchContextLayer = Layer.mergeAll(
    requestInitLayer,
    options.fetch === undefined
      ? Layer.empty
      : Layer.succeed(FetchHttpClient.Fetch, options.fetch),
  );
  return FetchHttpClient.layer.pipe(Layer.provide(fetchContextLayer));
};

const makeRun =
  (timeout: Duration.Duration) =>
  <A, E>(effect: Effect.Effect<A, E>) =>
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

interface ConnectorHttpRuntimeOptions {
  readonly baseUrl: string | URL;
  readonly timeout?: Duration.Input;
  readonly fetch?: typeof globalThis.fetch;
  readonly token?: Redacted.Redacted<string>;
}

const makeConnectorHttpRuntime = (options: ConnectorHttpRuntimeOptions) => {
  const timeout = Duration.fromInputUnsafe(
    options.timeout ?? DefaultConnectorTimeout,
  );
  const httpClientLayer = makeFetchHttpClientLayer(options);
  const authLayer =
    options.token === undefined
      ? Layer.empty
      : layerConnectorAuth(options.token);
  return {
    baseUrl: resolveBaseUrl(options.baseUrl),
    clientLayer: Layer.mergeAll(httpClientLayer, authLayer),
    run: makeRun(timeout),
  };
};

const makeConnectorHttp = (
  options: ConnectorHttpOptions,
): Effect.Effect<ConnectorHttpShape> => {
  const { baseUrl, clientLayer, run } = makeConnectorHttpRuntime(options);

  return Effect.gen(function* () {
    const client = yield* HttpApiClient.make(Api, { baseUrl });

    const describe: ConnectorHttpShape["describe"] = Effect.fn(
      "ConnectorHttp.describe",
    )(() => run(client.connector.describe()));

    return { describe };
  }).pipe(Effect.provide(clientLayer));
};

export const layerConnectorHttp = (
  options: ConnectorHttpOptions,
): Layer.Layer<ConnectorHttp> =>
  Layer.effect(ConnectorHttp, makeConnectorHttp(options));

export interface ConnectorHealthOptions {
  readonly baseUrl: string | URL;
  readonly timeout?: Duration.Input;
  readonly fetch?: typeof globalThis.fetch;
}

export interface ConnectorHealthShape {
  readonly probe: (
    options: ConnectorHealthOptions,
  ) => Effect.Effect<Health, ConnectorClientError>;
}

export class ConnectorHealth extends Context.Service<
  ConnectorHealth,
  ConnectorHealthShape
>()("opencode-bazook/client-runtime/ConnectorHealth") {}

interface ConnectorHealthProbe {
  readonly probe: () => Effect.Effect<Health, ConnectorClientError>;
}

const makeConnectorHealthProbe = (
  options: ConnectorHealthOptions,
): Effect.Effect<ConnectorHealthProbe> => {
  const { baseUrl, clientLayer, run } = makeConnectorHttpRuntime(options);

  return Effect.gen(function* () {
    // The public health endpoint is in the system group, which has no
    // client middleware. Building from that group keeps the probe free of
    // credentials and Authorization headers.
    const client = yield* HttpApiClient.fromGroup(SystemApi, { baseUrl });

    const probe: ConnectorHealthProbe["probe"] = Effect.fn(
      "ConnectorHealth.probe",
    )(() => run(client.health()));

    return { probe };
  }).pipe(Effect.provide(clientLayer));
};

const timeoutMillis = (options: {
  readonly timeout?: Duration.Input;
}): number => Duration.toMillis(options.timeout ?? DefaultConnectorTimeout);

interface HttpCacheKey {
  readonly baseUrl: string;
  readonly timeoutMillis: number;
  readonly fetch: typeof globalThis.fetch | undefined;
  readonly token: Redacted.Redacted<string> | undefined;
}

const httpCacheKey = (
  options: {
    readonly baseUrl: string | URL;
    readonly timeout?: Duration.Input;
    readonly fetch?: typeof globalThis.fetch;
  },
  token?: Redacted.Redacted<string>,
): HttpCacheKey => ({
  baseUrl: resolveBaseUrl(options.baseUrl),
  timeoutMillis: timeoutMillis(options),
  fetch: options.fetch,
  token,
});

const sameHttpCacheKey = (cached: HttpCacheKey, key: HttpCacheKey): boolean =>
  cached.baseUrl === key.baseUrl &&
  cached.timeoutMillis === key.timeoutMillis &&
  cached.fetch === key.fetch &&
  (cached.token === key.token ||
    (cached.token !== undefined &&
      key.token !== undefined &&
      Redacted.value(cached.token) === Redacted.value(key.token)));

interface CachedClient<O, C> {
  readonly get: (options: O) => Effect.Effect<C>;
  readonly invalidate: () => Effect.Effect<void>;
}

/**
 * Holds at most one cached client. A changed key replaces the previous client,
 * and `invalidate` drops it.
 */
const makeCachedClient = <O, C>(config: {
  readonly cacheKey: (options: O) => HttpCacheKey;
  readonly makeClient: (options: O) => Effect.Effect<C>;
}): Effect.Effect<CachedClient<O, C>> =>
  Effect.sync(() => {
    let current:
      | {
          readonly key: HttpCacheKey;
          readonly client: Effect.Effect<C>;
        }
      | undefined;

    const get: CachedClient<O, C>["get"] = (options) =>
      Effect.gen(function* () {
        const key = config.cacheKey(options);
        let entry = current;
        if (entry === undefined || !sameHttpCacheKey(entry.key, key)) {
          const client = yield* Effect.cached(config.makeClient(options));
          entry = { key, client };
          current = entry;
        }
        return yield* entry.client;
      });

    const invalidate: CachedClient<O, C>["invalidate"] = () =>
      Effect.sync(() => {
        current = undefined;
      });

    return { get, invalidate };
  });

export const layerConnectorHealth: Layer.Layer<ConnectorHealth> = Layer.effect(
  ConnectorHealth,
  Effect.gen(function* () {
    const clients = yield* makeCachedClient({
      cacheKey: (options: ConnectorHealthOptions) => httpCacheKey(options),
      makeClient: makeConnectorHealthProbe,
    });

    const probe: ConnectorHealthShape["probe"] = Effect.fn(
      "ConnectorHealth.probe",
    )(function* (options: ConnectorHealthOptions) {
      const client = yield* clients.get(options);
      return yield* client.probe();
    });

    return { probe };
  }),
);

export interface ConnectorHttpCacheShape {
  readonly get: (
    options: ConnectorHttpOptions,
  ) => Effect.Effect<ConnectorHttpShape>;
  readonly invalidate: () => Effect.Effect<void>;
}

/**
 * Reuses the expensive generated `HttpApiClient` across requests and
 * validation retries for the active connector credentials. Holds at most one
 * client; a changed base URL, token, timeout, or fetch implementation replaces
 * the previous client, and `invalidate` drops it on disconnect or credential
 * clear.
 */
export class ConnectorHttpCache extends Context.Service<
  ConnectorHttpCache,
  ConnectorHttpCacheShape
>()("opencode-bazook/client-runtime/ConnectorHttpCache") {}

export const layerConnectorHttpCache: Layer.Layer<ConnectorHttpCache> =
  Layer.effect(
    ConnectorHttpCache,
    Effect.gen(function* () {
      const clients = yield* makeCachedClient({
        cacheKey: (options: ConnectorHttpOptions) =>
          httpCacheKey(options, options.token),
        makeClient: makeConnectorHttp,
      });

      const get: ConnectorHttpCacheShape["get"] = Effect.fn(
        "ConnectorHttpCache.get",
      )((options) => clients.get(options));

      const invalidate: ConnectorHttpCacheShape["invalidate"] = Effect.fn(
        "ConnectorHttpCache.invalidate",
      )(() => clients.invalidate());

      return { get, invalidate };
    }),
  );
