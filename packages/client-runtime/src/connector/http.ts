import {
  Api,
  ConnectorAuth,
  type AwsIdentity,
  type ConnectorDescriptor,
  type DeploymentCreated,
  type DeploymentPasswordRevealResponse,
  type DeploymentQuery,
  type DeploymentRequest,
  type DeploymentSnapshot,
  type DeploymentSummary,
} from "@opencode-bazook/contracts";
import { Context, Duration, Effect, Layer, Redacted } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient, HttpApiMiddleware } from "effect/http-api";
import {
  ConnectorTimeout,
  decodeConnectorError,
  type ConnectorClientError,
} from "./failure.ts";

export * from "./failure.ts";

export const DefaultConnectorTimeout = Duration.seconds(5);

const layerConnectorAuth = (token: Redacted.Redacted<string>) =>
  HttpApiMiddleware.layerClient(ConnectorAuth, ({ next, request }) =>
    next(HttpClientRequest.bearerToken(request, Redacted.value(token))),
  );

export interface ConnectorHttpShape {
  readonly describe: () => Effect.Effect<
    ConnectorDescriptor,
    ConnectorClientError
  >;
  readonly awsIdentity: () => Effect.Effect<AwsIdentity, ConnectorClientError>;
  readonly createDeployment: (
    request: DeploymentRequest,
  ) => Effect.Effect<DeploymentCreated, ConnectorClientError>;
  readonly listDeployments: () => Effect.Effect<
    ReadonlyArray<DeploymentSummary>,
    ConnectorClientError
  >;
  readonly getDeployment: (
    id: string,
    options?: DeploymentQuery,
  ) => Effect.Effect<DeploymentSnapshot, ConnectorClientError>;
  readonly deleteDeployment: (
    id: string,
  ) => Effect.Effect<DeploymentSnapshot, ConnectorClientError>;
  readonly revealDeploymentPassword: (
    id: string,
  ) => Effect.Effect<DeploymentPasswordRevealResponse, ConnectorClientError>;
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

const timeoutError = (): ConnectorTimeout =>
  new ConnectorTimeout({ message: "Connector request timed out" });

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
      Effect.catch((error) => Effect.fail(decodeConnectorError(error))),
      // A single timeout bounds the whole request, including response
      // headers and body decoding.
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () => Effect.fail(timeoutError()),
      }),
    );

interface ConnectorRequestOptions {
  readonly baseUrl: string | URL;
  readonly timeout?: Duration.Input;
  readonly fetch?: typeof globalThis.fetch;
}

/**
 * Builds a connector API client with the shared timeout, fetch-layer, and
 * request classification pipeline. `makeClient` selects the API group and
 * `middlewareLayer` supplies any client middleware that group requires.
 */
export const makeConnectorClient = <Client, Shape, Middleware>(
  options: ConnectorRequestOptions,
  middlewareLayer: Layer.Layer<Middleware>,
  makeClient: (
    baseUrl: string,
  ) => Effect.Effect<Client, never, HttpClient.HttpClient | Middleware>,
  build: (client: Client, run: ReturnType<typeof makeRun>) => Shape,
): Effect.Effect<Shape> => {
  const timeout = Duration.fromInputUnsafe(
    options.timeout ?? DefaultConnectorTimeout,
  );
  const httpClientLayer = makeFetchHttpClientLayer(options);
  const run = makeRun(timeout);
  const baseUrl = resolveBaseUrl(options.baseUrl);

  return Effect.gen(function* () {
    const client = yield* makeClient(baseUrl);
    return build(client, run);
  }).pipe(Effect.provide(Layer.mergeAll(httpClientLayer, middlewareLayer)));
};

export const makeConnectorHttp = (
  options: ConnectorHttpOptions,
): Effect.Effect<ConnectorHttpShape> =>
  makeConnectorClient(
    options,
    layerConnectorAuth(options.token),
    (baseUrl) => HttpApiClient.make(Api, { baseUrl }),
    (client, run) => {
      const describe: ConnectorHttpShape["describe"] = Effect.fn(
        "ConnectorHttp.describe",
      )(() => run(client.connector.describe()));
      const awsIdentity: ConnectorHttpShape["awsIdentity"] = Effect.fn(
        "ConnectorHttp.awsIdentity",
      )(() => run(client.connector.awsIdentity()));
      const createDeployment: ConnectorHttpShape["createDeployment"] =
        Effect.fn("ConnectorHttp.createDeployment")((request) =>
          run(client.connector.createDeployment({ payload: request })),
        );
      const listDeployments: ConnectorHttpShape["listDeployments"] = Effect.fn(
        "ConnectorHttp.listDeployments",
      )(() => run(client.connector.listDeployments()));
      const getDeployment: ConnectorHttpShape["getDeployment"] = Effect.fn(
        "ConnectorHttp.getDeployment",
      )((id, options) =>
        run(
          client.connector.getDeployment({
            params: { id },
            query:
              options?.afterSeq === undefined
                ? {}
                : { afterSeq: options.afterSeq },
          }),
        ),
      );
      const deleteDeployment: ConnectorHttpShape["deleteDeployment"] =
        Effect.fn("ConnectorHttp.deleteDeployment")((id) =>
          run(client.connector.deleteDeployment({ params: { id } })),
        );
      const revealDeploymentPassword: ConnectorHttpShape["revealDeploymentPassword"] =
        Effect.fn("ConnectorHttp.revealDeploymentPassword")(function* (id) {
          const response = yield* run(
            client.connector.revealDeploymentPassword({ params: { id } }),
          );
          return response.body;
        });

      return {
        describe,
        awsIdentity,
        createDeployment,
        listDeployments,
        getDeployment,
        deleteDeployment,
        revealDeploymentPassword,
      };
    },
  );

export const layerConnectorHttp = (
  options: ConnectorHttpOptions,
): Layer.Layer<ConnectorHttp> =>
  Layer.effect(ConnectorHttp, makeConnectorHttp(options));

const timeoutMillis = (options: {
  readonly timeout?: Duration.Input;
}): number => Duration.toMillis(options.timeout ?? DefaultConnectorTimeout);

/**
 * Normalizes the transport options shared by connector HTTP clients and
 * probes so caches replace clients when any wire-level setting changes.
 */
export const connectorTransportCacheKey = (options: {
  readonly baseUrl: string | URL;
  readonly timeout?: Duration.Input;
  readonly fetch?: typeof globalThis.fetch;
}): readonly unknown[] => [
  resolveBaseUrl(options.baseUrl),
  timeoutMillis(options),
  options.fetch,
];
