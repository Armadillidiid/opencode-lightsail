import { assert, describe, it } from "@effect/vitest";
import { Cause, Effect, Layer, Logger, References, Schema } from "effect";
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http";
import {
  HttpApi,
  HttpApiBuilder,
  HttpApiEndpoint,
  HttpApiGroup,
} from "effect/http-api";
import {
  ConnectorInternalError,
  ConnectorInvalidRequest,
  ConnectorSchemaError,
} from "@opencode-bazook/contracts";
import { ConnectorToken } from "../src/auth/token.ts";
import { AwsIdentity } from "../src/aws/identity.ts";
import { DefaultDevWebOrigins, DefaultPort } from "../src/config.ts";
import { RevealUnavailable } from "../src/deployments/errors.ts";
import {
  DeploymentService,
  type DeploymentServiceService,
} from "../src/deployments/service.ts";
import { schemaErrorLayer } from "../src/http/failed-request.ts";
import { UrlRedactionLive } from "../src/http/logging.ts";
import { webRawRequestTarget } from "../src/http/request-target-adapters.ts";
import {
  makeConnectorSecurityLayer,
  makeConnectorSecurityPolicy,
} from "../src/http/security.ts";
import { ApiLive } from "../src/server.ts";
import { UnusedDeploymentService } from "./helpers/deployment.ts";

const TestToken = "failed-request-test-token";
const TestIdentity = {
  profile: null,
  account: "123456789012",
  arn: "arn:aws:iam::123456789012:user/operator",
  defaultRegion: "eu-west-2",
} as const;
const HostedWebOrigin = "https://app.example.test";
const Port = DefaultPort;
const DefaultHost = `127.0.0.1:${Port}`;
const BaseUrl = `http://127.0.0.1:${Port}`;
const AllowedOrigins = [HostedWebOrigin, ...DefaultDevWebOrigins];

interface CapturedLog {
  readonly annotations: Readonly<Record<string, unknown>>;
  readonly cause: string;
  readonly level: string;
  readonly message: string;
}

const makeLogCollector = () => {
  const logs: CapturedLog[] = [];
  const logger = Logger.make<unknown, void>((options) => {
    logs.push({
      annotations: {
        ...options.fiber.getRef(References.CurrentLogAnnotations),
      },
      cause: Cause.pretty(options.cause),
      level: options.logLevel,
      message: Array.isArray(options.message)
        ? options.message
            .map((part) => (typeof part === "string" ? part : String(part)))
            .join(" ")
        : String(options.message),
    });
  });
  return { logs, layer: Logger.layer([logger]) };
};

const makePolicy = () =>
  makeConnectorSecurityPolicy({
    host: "127.0.0.1",
    port: Port,
    allowedOrigins: AllowedOrigins,
  });

const securityLayer = () =>
  makeConnectorSecurityLayer(makePolicy(), webRawRequestTarget);

const defectRoutes = () =>
  Layer.mergeAll(
    HttpRouter.add("GET", "/defect", Effect.die(new Error("boom"))),
    HttpRouter.add(
      "GET",
      "/defect-secret",
      Effect.die(
        new Error(
          "boom Authorization: Bearer cause-secret at /connector?token=cause-query-secret&api_key=cause-api-key",
        ),
      ),
    ),
    HttpRouter.add(
      "GET",
      "/explicit-response",
      Effect.die(HttpServerResponse.text("explicit response", { status: 503 })),
    ),
    HttpRouter.add(
      "GET",
      "/empty-error",
      Effect.succeed(HttpServerResponse.empty({ status: 500 })),
    ),
  );

const makeConnectorAppLayer = (
  loggerLayer: Layer.Layer<never>,
  service: DeploymentServiceService = UnusedDeploymentService,
) =>
  Layer.mergeAll(
    ApiLive,
    securityLayer(),
    UrlRedactionLive,
    loggerLayer,
    defectRoutes(),
  ).pipe(
    HttpRouter.provideRequest(
      Layer.mergeAll(
        AwsIdentity.layerOf(TestIdentity),
        DeploymentService.layerOf(service),
      ),
    ),
    Layer.provide(ConnectorToken.layerOf(TestToken)),
    Layer.provide(HttpServer.layerServices),
  );

type AppComponentName = "api" | "security" | "urlRedaction" | "logger";
type AppComponentOrder = readonly [
  AppComponentName,
  AppComponentName,
  AppComponentName,
  AppComponentName,
];

const connectorComponentLayer = (
  name: AppComponentName,
  loggerLayer: Layer.Layer<never>,
) => {
  switch (name) {
    case "api":
      return ApiLive;
    case "security":
      return securityLayer();
    case "urlRedaction":
      return UrlRedactionLive;
    case "logger":
      return loggerLayer;
  }
};

const makePermutedConnectorAppLayer = (
  order: AppComponentOrder,
  loggerLayer: Layer.Layer<never>,
): Layer.Layer<never, never, HttpRouter.HttpRouter> =>
  Layer.mergeAll(
    connectorComponentLayer(order[0], loggerLayer),
    connectorComponentLayer(order[1], loggerLayer),
    connectorComponentLayer(order[2], loggerLayer),
    connectorComponentLayer(order[3], loggerLayer),
    defectRoutes(),
  ).pipe(
    HttpRouter.provideRequest(
      Layer.mergeAll(
        AwsIdentity.layerOf(TestIdentity),
        DeploymentService.layerOf(UnusedDeploymentService),
      ),
    ),
    Layer.provide(ConnectorToken.layerOf(TestToken)),
    Layer.provide(HttpServer.layerServices),
  );

const EchoPayload = Schema.Struct({ count: Schema.Number });

const SecretRejectionMessage =
  "Authorization: Bearer schema-log-secret api_key=schema-log-api-key";
const SecretCheckedString = Schema.String.check(
  Schema.makeFilter(() => false, { message: SecretRejectionMessage }),
);
const SecretRejectPayload = Schema.Struct({ value: SecretCheckedString });

const EncodingFailureMessage =
  "cannot encode Authorization: Bearer encode-log-secret api_key=encode-log-api-key";
const UnencodableString = Schema.String.check(
  Schema.makeFilter(() => false, { message: EncodingFailureMessage }),
);

const CombinedTestApi = HttpApi.make("combinedTest")
  .add(
    HttpApiGroup.make("combined", { topLevel: true }).add(
      HttpApiEndpoint.post("echo", "/echo", {
        payload: EchoPayload,
        success: EchoPayload,
      }),
      HttpApiEndpoint.post("secretReject", "/secret-reject", {
        payload: SecretRejectPayload,
        success: SecretRejectPayload,
      }),
      HttpApiEndpoint.get("broken", "/broken", {
        success: UnencodableString,
      }),
    ),
  )
  .middleware(ConnectorSchemaError);

const CombinedTestHandlers = HttpApiBuilder.group(
  CombinedTestApi,
  "combined",
  (handlers) =>
    handlers.handleAll({
      echo: ({ payload }) => Effect.succeed(payload),
      secretReject: ({ payload }) => Effect.succeed(payload),
      broken: () => Effect.succeed("ok"),
    }),
);

const makeCombinedTestAppLayer = (loggerLayer: Layer.Layer<never>) =>
  Layer.mergeAll(
    HttpApiBuilder.layer(CombinedTestApi).pipe(
      Layer.provide(CombinedTestHandlers.pipe(Layer.provide(schemaErrorLayer))),
    ),
    securityLayer(),
    UrlRedactionLive,
    loggerLayer,
  ).pipe(Layer.provide(HttpServer.layerServices));

const makeSchemaErrorOnlyAppLayer = (): Layer.Layer<
  never,
  never,
  HttpRouter.HttpRouter
> =>
  HttpApiBuilder.layer(CombinedTestApi).pipe(
    Layer.provide(CombinedTestHandlers.pipe(Layer.provide(schemaErrorLayer))),
    Layer.provide(HttpServer.layerServices),
  );

const makeConcurrentTestAppLayer = (loggerLayer: Layer.Layer<never>) =>
  Layer.mergeAll(
    HttpApiBuilder.layer(CombinedTestApi).pipe(
      Layer.provide(CombinedTestHandlers.pipe(Layer.provide(schemaErrorLayer))),
    ),
    securityLayer(),
    UrlRedactionLive,
    loggerLayer,
    defectRoutes(),
  ).pipe(Layer.provide(HttpServer.layerServices));

type Handler = (request: Request) => Promise<Response>;

const withHandler = <A, E>(
  layer: Layer.Layer<never, never, HttpRouter.HttpRouter>,
  f: (handler: Handler) => Effect.Effect<A, E>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => HttpRouter.toWebHandler(layer, { disableLogger: true })),
    ({ handler }) => f(handler),
    ({ dispose }) => Effect.promise(dispose),
  );

interface RequestOptions {
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}

const makeRequest = (path: string, options: RequestOptions = {}): Request =>
  new Request(BaseUrl + path, {
    method: options.method,
    headers: {
      host: DefaultHost,
      ...options.headers,
    },
    body: options.body,
  });

const sendJson = (
  handler: Handler,
  path: string,
  body: unknown,
  method = "POST",
) =>
  Effect.tryPromise(() =>
    handler(
      makeRequest(path, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    ),
  );

const send = (handler: Handler, request: Request) =>
  Effect.tryPromise(() => handler(request));

const decodeInternalError = (response: Response) =>
  Effect.tryPromise(() => response.json()).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(ConnectorInternalError)),
  );

const decodeInvalidRequest = (response: Response) =>
  Effect.tryPromise(() => response.json()).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(ConnectorInvalidRequest)),
  );

const revealUnavailableService: DeploymentServiceService = {
  ...UnusedDeploymentService,
  revealPassword: () =>
    Effect.fail(
      new RevealUnavailable({
        message: "Password reveal is no longer available",
        reason: "already_revealed",
      }),
    ),
};

describe("Combined failed-request reporting", () => {
  it.effect(
    "reports exactly one redacted log for a defect 500 in the combined connector app",
    () => {
      const collector = makeLogCollector();
      return withHandler(makeConnectorAppLayer(collector.layer), (handler) =>
        Effect.gen(function* () {
          const response = yield* send(
            handler,
            makeRequest(
              "/defect-secret?token=route-secret&api_key=route-api-key",
              {
                headers: {
                  authorization: `Bearer ${TestToken}`,
                  cookie: "session=cookie-secret",
                },
              },
            ),
          );

          assert.strictEqual(response.status, 500);
          assert.include(
            response.headers.get("content-type") ?? "",
            "application/json",
          );
          const body = yield* decodeInternalError(response);
          assert.instanceOf(body, ConnectorInternalError);
          assert.strictEqual(body._tag, "ConnectorInternalError");
          assert.strictEqual(
            body.message,
            "Server failed to handle the request. Check server logs for details.",
          );
          assert.match(body.ref, /^err_[0-9a-f]{8}$/);
          const responseText = JSON.stringify(body);
          assert.notInclude(responseText, "boom");
          assert.notInclude(responseText, "cause-secret");
          assert.notInclude(responseText, "route-secret");

          assert.strictEqual(collector.logs.length, 1);
          const log = collector.logs[0];
          assert.strictEqual(log.level, "Error");
          assert.strictEqual(log.message, "request failed");
          assert.strictEqual(log.annotations["http.method"], "GET");
          assert.strictEqual(
            log.annotations["http.url"],
            "/defect-secret?token=REDACTED&api_key=REDACTED",
          );
          assert.strictEqual(log.annotations["http.status"], 500);
          assert.strictEqual(log.annotations.ref, body.ref);
          assert.strictEqual(
            log.annotations.route,
            "GET /defect-secret?token=REDACTED&api_key=REDACTED",
          );
          assert.include(log.cause, "boom");
          assert.include(log.cause, "REDACTED");

          const serialized = JSON.stringify(collector.logs);
          assert.notInclude(serialized, "route-secret");
          assert.notInclude(serialized, "route-api-key");
          assert.notInclude(serialized, "cause-secret");
          assert.notInclude(serialized, "cause-query-secret");
          assert.notInclude(serialized, "cause-api-key");
          assert.notInclude(serialized, "cookie-secret");
          assert.notInclude(serialized, TestToken);
        }),
      );
    },
  );

  it.effect(
    "returns a single-log bounded typed 400 for schema rejection",
    () => {
      const collector = makeLogCollector();
      return withHandler(makeCombinedTestAppLayer(collector.layer), (handler) =>
        Effect.gen(function* () {
          const response = yield* sendJson(
            handler,
            "/echo?token=schema-query-secret",
            { count: "x".repeat(2000) },
          );

          assert.strictEqual(response.status, 400);
          assert.include(
            response.headers.get("content-type") ?? "",
            "application/json",
          );
          const body = yield* decodeInvalidRequest(response);
          assert.instanceOf(body, ConnectorInvalidRequest);
          assert.strictEqual(body._tag, "ConnectorInvalidRequest");
          assert.strictEqual(body.kind, "Payload");
          assert.include(body.message, "Expected");
          assert.isAtMost(body.message.length, 1024 + 32);

          assert.strictEqual(collector.logs.length, 1);
          const log = collector.logs[0];
          assert.strictEqual(log.level, "Error");
          assert.strictEqual(log.message, "schema rejection");
          assert.strictEqual(log.annotations["http.method"], "POST");
          assert.strictEqual(
            log.annotations["http.url"],
            "/echo?token=REDACTED",
          );
          assert.strictEqual(log.annotations["http.status"], 400);
          assert.strictEqual(log.annotations.kind, "Payload");
          assert.strictEqual(typeof log.annotations.reason, "string");
          assert.isAtMost(String(log.annotations.reason).length, 1024 + 32);
          assert.notInclude(
            JSON.stringify(collector.logs),
            "schema-query-secret",
          );
          assert.include(JSON.stringify(collector.logs), "token=REDACTED");
        }),
      );
    },
  );

  it.effect(
    "redacts credential-like schema failure messages from logs while keeping the typed 400",
    () => {
      const collector = makeLogCollector();
      return withHandler(makeCombinedTestAppLayer(collector.layer), (handler) =>
        Effect.gen(function* () {
          const response = yield* sendJson(
            handler,
            "/secret-reject?token=schema-query-secret",
            { value: "invalid" },
          );

          assert.strictEqual(response.status, 400);
          assert.include(
            response.headers.get("content-type") ?? "",
            "application/json",
          );
          const body = yield* decodeInvalidRequest(response);
          assert.instanceOf(body, ConnectorInvalidRequest);
          assert.strictEqual(body._tag, "ConnectorInvalidRequest");
          assert.strictEqual(body.kind, "Payload");
          assert.include(body.message, "Authorization");

          assert.strictEqual(collector.logs.length, 1);
          const log = collector.logs[0];
          assert.strictEqual(log.level, "Error");
          assert.strictEqual(log.message, "schema rejection");
          assert.strictEqual(log.annotations["http.method"], "POST");
          assert.strictEqual(
            log.annotations["http.url"],
            "/secret-reject?token=REDACTED",
          );
          assert.strictEqual(log.annotations["http.status"], 400);
          assert.strictEqual(log.annotations.kind, "Payload");
          assert.strictEqual(typeof log.annotations.reason, "string");
          assert.include(String(log.annotations.reason), "REDACTED");

          const serialized = JSON.stringify(collector.logs);
          assert.notInclude(serialized, "schema-log-secret");
          assert.notInclude(serialized, "schema-log-api-key");
          assert.notInclude(serialized, "schema-query-secret");
        }),
      );
    },
  );

  it.effect(
    "reports exactly one redacted log for response encoding 500",
    () => {
      const collector = makeLogCollector();
      return withHandler(makeCombinedTestAppLayer(collector.layer), (handler) =>
        Effect.gen(function* () {
          const response = yield* send(
            handler,
            makeRequest("/broken?token=encode-query-secret"),
          );

          assert.strictEqual(response.status, 500);
          assert.include(
            response.headers.get("content-type") ?? "",
            "application/json",
          );
          const body = yield* decodeInternalError(response);
          assert.instanceOf(body, ConnectorInternalError);
          assert.strictEqual(body._tag, "ConnectorInternalError");
          assert.strictEqual(
            body.message,
            "Server failed to encode its response. Check server logs for details.",
          );
          assert.match(body.ref, /^err_[0-9a-f]{8}$/);
          const responseText = JSON.stringify(body);
          assert.notInclude(responseText, "cannot encode");
          assert.notInclude(responseText, "Expected string");
          assert.notInclude(responseText, "encode-log-secret");
          assert.notInclude(responseText, "encode-log-api-key");

          assert.strictEqual(collector.logs.length, 1);
          const log = collector.logs[0];
          assert.strictEqual(log.level, "Error");
          assert.strictEqual(log.message, "failed to encode response");
          assert.strictEqual(log.annotations["http.method"], "GET");
          assert.strictEqual(
            log.annotations["http.url"],
            "/broken?token=REDACTED",
          );
          assert.strictEqual(log.annotations["http.status"], 500);
          assert.strictEqual(log.annotations.ref, body.ref);
          assert.strictEqual(log.annotations.kind, "Body");
          assert.strictEqual(log.annotations.endpoint, "combined.broken");
          assert.strictEqual(log.annotations.route, "GET /broken");
          assert.strictEqual(typeof log.annotations.reason, "string");
          assert.include(String(log.annotations.reason), "REDACTED");

          const serialized = JSON.stringify(collector.logs);
          assert.notInclude(serialized, "encode-log-secret");
          assert.notInclude(serialized, "encode-log-api-key");
          assert.notInclude(serialized, "encode-query-secret");
          assert.notInclude(serialized, "Expected string");
        }),
      );
    },
  );

  it.effect(
    "emits exactly one log per failed status and none for successful requests",
    () => {
      const collector = makeLogCollector();
      return withHandler(
        makeConnectorAppLayer(collector.layer, revealUnavailableService),
        (handler) =>
          Effect.gen(function* () {
            interface MatrixCase {
              readonly name: string;
              readonly request: () => Request;
              readonly expectedStatus: number;
              readonly expectedLog?: {
                readonly method: string;
                readonly url: string;
                readonly status: number;
              };
            }

            const cases: ReadonlyArray<MatrixCase> = [
              {
                name: "missing bearer",
                request: () =>
                  makeRequest(
                    "/connector?token=missing-secret&api_key=missing-api-key",
                    {
                      headers: {
                        cookie: "session=cookie-missing-secret",
                      },
                    },
                  ),
                expectedStatus: 401,
                expectedLog: {
                  method: "GET",
                  url: "/connector?token=REDACTED&api_key=REDACTED",
                  status: 401,
                },
              },
              {
                name: "invalid bearer",
                request: () =>
                  makeRequest("/connector?token=invalid-secret", {
                    headers: {
                      authorization: "Bearer invalid-bearer-secret",
                      cookie: "session=cookie-invalid-secret",
                    },
                  }),
                expectedStatus: 401,
                expectedLog: {
                  method: "GET",
                  url: "/connector?token=REDACTED",
                  status: 401,
                },
              },
              {
                name: "Host rejection",
                request: () =>
                  makeRequest("/health?token=host-secret", {
                    headers: {
                      host: "evil.example",
                      cookie: "session=cookie-host-secret",
                    },
                  }),
                expectedStatus: 403,
                expectedLog: {
                  method: "GET",
                  url: "/health?token=REDACTED",
                  status: 403,
                },
              },
              {
                name: "Origin rejection",
                request: () =>
                  makeRequest("/health?token=origin-secret", {
                    headers: {
                      origin: "https://evil.example",
                      cookie: "session=cookie-origin-secret",
                    },
                  }),
                expectedStatus: 403,
                expectedLog: {
                  method: "GET",
                  url: "/health?token=REDACTED",
                  status: 403,
                },
              },
              {
                name: "request-site navigation rejection",
                request: () =>
                  makeRequest("/connector?token=site-secret", {
                    headers: {
                      authorization: `Bearer ${TestToken}`,
                      "sec-fetch-site": "cross-site",
                      "sec-fetch-mode": "navigate",
                    },
                  }),
                expectedStatus: 403,
                expectedLog: {
                  method: "GET",
                  url: "/connector?token=REDACTED",
                  status: 403,
                },
              },
              {
                name: "malformed raw target",
                request: () =>
                  makeRequest("//evil.example/health?token=target-secret"),
                expectedStatus: 400,
                expectedLog: {
                  method: "GET",
                  url: "//evil.example/health?token=REDACTED",
                  status: 400,
                },
              },
              {
                name: "unknown route",
                request: () =>
                  makeRequest("/does-not-exist?token=missing-route-secret", {
                    headers: {
                      cookie: "session=cookie-route-secret",
                    },
                  }),
                expectedStatus: 404,
                expectedLog: {
                  method: "GET",
                  url: "/does-not-exist?token=REDACTED",
                  status: 404,
                },
              },
              {
                name: "declared reveal unavailable",
                request: () =>
                  makeRequest(
                    "/deployments/dep-1/password/reveal?token=reveal-query-secret",
                    {
                      method: "POST",
                      headers: {
                        authorization: `Bearer ${TestToken}`,
                        origin: HostedWebOrigin,
                        cookie: "session=cookie-reveal-secret",
                      },
                    },
                  ),
                expectedStatus: 409,
                expectedLog: {
                  method: "POST",
                  url: "/deployments/dep-1/password/reveal?token=REDACTED",
                  status: 409,
                },
              },
              {
                name: "explicit 503 response defect",
                request: () =>
                  makeRequest("/explicit-response?token=explicit-secret", {
                    headers: {
                      authorization: `Bearer ${TestToken}`,
                      cookie: "session=cookie-explicit-secret",
                    },
                  }),
                expectedStatus: 503,
                expectedLog: {
                  method: "GET",
                  url: "/explicit-response?token=REDACTED",
                  status: 503,
                },
              },
              {
                name: "successful health",
                request: () =>
                  makeRequest("/health?token=success-health-secret"),
                expectedStatus: 200,
              },
              {
                name: "successful connector describe",
                request: () =>
                  makeRequest("/connector?token=success-connector-secret", {
                    headers: {
                      authorization: `Bearer ${TestToken}`,
                    },
                  }),
                expectedStatus: 200,
              },
              {
                name: "OPTIONS preflight",
                request: () =>
                  makeRequest("/connector?token=preflight-secret", {
                    method: "OPTIONS",
                    headers: {
                      origin: HostedWebOrigin,
                      "access-control-request-method": "GET",
                      "access-control-request-headers":
                        "authorization,content-type",
                    },
                  }),
                expectedStatus: 204,
              },
            ];

            const responseBodies: string[] = [];
            let logged = 0;
            for (const testCase of cases) {
              const response = yield* send(handler, testCase.request());
              assert.strictEqual(
                response.status,
                testCase.expectedStatus,
                testCase.name,
              );
              const bodyText = yield* Effect.tryPromise(() => response.text());
              responseBodies.push(bodyText);

              if (testCase.expectedLog === undefined) {
                assert.strictEqual(
                  collector.logs.length,
                  logged,
                  `${testCase.name} must not log`,
                );
                continue;
              }

              logged += 1;
              assert.strictEqual(
                collector.logs.length,
                logged,
                `${testCase.name} must log exactly once`,
              );
              const log = collector.logs[logged - 1];
              assert.strictEqual(log.level, "Error", testCase.name);
              assert.strictEqual(log.message, "request failed", testCase.name);
              assert.strictEqual(
                log.annotations["http.method"],
                testCase.expectedLog.method,
                testCase.name,
              );
              assert.strictEqual(
                log.annotations["http.url"],
                testCase.expectedLog.url,
                testCase.name,
              );
              assert.strictEqual(
                log.annotations["http.status"],
                testCase.expectedLog.status,
                testCase.name,
              );
              assert.isUndefined(log.annotations.authorization, testCase.name);
              assert.isUndefined(log.annotations.cookie, testCase.name);
            }

            const failedCount = cases.filter(
              (testCase) => testCase.expectedLog !== undefined,
            ).length;
            assert.strictEqual(collector.logs.length, failedCount);
            assert.strictEqual(failedCount, 9);

            const serializedLogs = JSON.stringify(collector.logs);
            const serializedBodies = responseBodies.join("\n");
            const secrets = [
              "missing-secret",
              "missing-api-key",
              "cookie-missing-secret",
              "invalid-secret",
              "invalid-bearer-secret",
              "cookie-invalid-secret",
              "host-secret",
              "cookie-host-secret",
              "origin-secret",
              "cookie-origin-secret",
              "site-secret",
              "target-secret",
              "missing-route-secret",
              "cookie-route-secret",
              "reveal-query-secret",
              "cookie-reveal-secret",
              "explicit-secret",
              "cookie-explicit-secret",
              "success-health-secret",
              "success-connector-secret",
              "preflight-secret",
              TestToken,
            ];
            for (const secret of secrets) {
              assert.notInclude(serializedLogs, secret);
              assert.notInclude(serializedBodies, secret);
            }
            assert.notInclude(
              JSON.stringify(collector.logs[2]),
              "evil.example",
            );
            assert.notInclude(
              JSON.stringify(collector.logs[3]),
              "evil.example",
            );
          }),
      );
    },
  );

  it.effect(
    "does not convert explicit empty 500 responses into typed internal errors",
    () => {
      const collector = makeLogCollector();
      return withHandler(makeConnectorAppLayer(collector.layer), (handler) =>
        Effect.gen(function* () {
          const response = yield* send(
            handler,
            makeRequest("/empty-error?token=empty-error-secret", {
              headers: { authorization: `Bearer ${TestToken}` },
            }),
          );

          assert.strictEqual(response.status, 500);
          const bodyText = yield* Effect.tryPromise(() => response.text());
          assert.strictEqual(bodyText, "");

          assert.strictEqual(collector.logs.length, 1);
          const log = collector.logs[0];
          assert.strictEqual(log.level, "Error");
          assert.strictEqual(log.message, "request failed");
          assert.deepStrictEqual(log.annotations, {
            "http.method": "GET",
            "http.url": "/empty-error?token=REDACTED",
            "http.status": 500,
          });
          assert.strictEqual(log.cause, "");
          assert.notInclude(
            JSON.stringify(collector.logs),
            "empty-error-secret",
          );
        }),
      );
    },
  );

  it.effect(
    "keeps standalone schema error layer typed behavior without failed-request reporting",
    () => {
      return withHandler(makeSchemaErrorOnlyAppLayer(), (handler) =>
        Effect.gen(function* () {
          const rejected = yield* sendJson(handler, "/echo", {
            count: "nope",
          });
          assert.strictEqual(rejected.status, 400);
          assert.include(
            rejected.headers.get("content-type") ?? "",
            "application/json",
          );
          const rejectedBody = yield* decodeInvalidRequest(rejected);
          assert.instanceOf(rejectedBody, ConnectorInvalidRequest);
          assert.strictEqual(rejectedBody._tag, "ConnectorInvalidRequest");
          assert.strictEqual(rejectedBody.kind, "Payload");
          assert.include(rejectedBody.message, "Expected");

          const broken = yield* send(handler, makeRequest("/broken"));
          assert.strictEqual(broken.status, 500);
          assert.include(
            broken.headers.get("content-type") ?? "",
            "application/json",
          );
          const brokenBody = yield* decodeInternalError(broken);
          assert.instanceOf(brokenBody, ConnectorInternalError);
          assert.strictEqual(brokenBody._tag, "ConnectorInternalError");
          assert.strictEqual(
            brokenBody.message,
            "Server failed to encode its response. Check server logs for details.",
          );
          assert.match(brokenBody.ref, /^err_[0-9a-f]{8}$/);
        }),
      );
    },
  );

  it.effect(
    "isolates concurrent failed-request details between requests",
    () => {
      const collector = makeLogCollector();
      return withHandler(
        makeConcurrentTestAppLayer(collector.layer),
        (handler) =>
          Effect.gen(function* () {
            const [rejected, defect] = yield* Effect.all(
              [
                sendJson(handler, "/echo?token=concurrent-query-secret", {
                  count: "nope",
                }),
                send(
                  handler,
                  makeRequest("/defect?token=concurrent-defect-secret", {
                    headers: { authorization: `Bearer ${TestToken}` },
                  }),
                ),
              ],
              { concurrency: "unbounded" },
            );

            assert.strictEqual(rejected.status, 400);
            const rejectedBody = yield* decodeInvalidRequest(rejected);
            assert.strictEqual(rejectedBody._tag, "ConnectorInvalidRequest");
            assert.strictEqual(rejectedBody.kind, "Payload");

            assert.strictEqual(defect.status, 500);
            const defectBody = yield* decodeInternalError(defect);
            assert.strictEqual(defectBody._tag, "ConnectorInternalError");
            assert.strictEqual(
              defectBody.message,
              "Server failed to handle the request. Check server logs for details.",
            );
            assert.match(defectBody.ref, /^err_[0-9a-f]{8}$/);

            assert.strictEqual(collector.logs.length, 2);
            const schemaLog = collector.logs.find(
              (log) => log.annotations["http.status"] === 400,
            );
            const defectLog = collector.logs.find(
              (log) => log.annotations["http.status"] === 500,
            );
            assert.isDefined(schemaLog);
            assert.isDefined(defectLog);

            assert.strictEqual(schemaLog.level, "Error");
            assert.strictEqual(schemaLog.message, "schema rejection");
            assert.strictEqual(schemaLog.annotations["http.method"], "POST");
            assert.strictEqual(
              schemaLog.annotations["http.url"],
              "/echo?token=REDACTED",
            );
            assert.strictEqual(schemaLog.annotations.kind, "Payload");
            assert.strictEqual(typeof schemaLog.annotations.reason, "string");
            assert.isUndefined(schemaLog.annotations.ref);

            assert.strictEqual(defectLog.level, "Error");
            assert.strictEqual(defectLog.message, "request failed");
            assert.strictEqual(defectLog.annotations["http.method"], "GET");
            assert.strictEqual(
              defectLog.annotations["http.url"],
              "/defect?token=REDACTED",
            );
            assert.strictEqual(defectLog.annotations.ref, defectBody.ref);
            assert.strictEqual(
              defectLog.annotations.route,
              "GET /defect?token=REDACTED",
            );
            assert.isUndefined(defectLog.annotations.kind);
            assert.isUndefined(defectLog.annotations.reason);
            assert.include(defectLog.cause, "boom");

            const serialized = JSON.stringify(collector.logs);
            assert.notInclude(serialized, "concurrent-query-secret");
            assert.notInclude(serialized, "concurrent-defect-secret");
            assert.notInclude(serialized, TestToken);
          }),
      );
    },
  );

  it.effect("reports once per failure regardless of layer merge order", () => {
    const orders: ReadonlyArray<AppComponentOrder> = [
      ["api", "security", "urlRedaction", "logger"],
      ["security", "logger", "api", "urlRedaction"],
      ["logger", "urlRedaction", "api", "security"],
      ["urlRedaction", "api", "logger", "security"],
    ];
    interface OutcomeSignature {
      readonly defectStatus: number;
      readonly defectTag: string;
      readonly defectMessage: string;
      readonly forbiddenStatus: number;
      readonly forbiddenBody: unknown;
      readonly repeatStatus: number;
      readonly healthStatus: number;
    }
    const signatures: OutcomeSignature[] = [];

    return Effect.gen(function* () {
      for (const order of orders) {
        const collector = makeLogCollector();
        yield* withHandler(
          makePermutedConnectorAppLayer(order, collector.layer),
          (handler) =>
            Effect.gen(function* () {
              const defect = yield* send(
                handler,
                makeRequest("/defect?token=order-route-secret", {
                  headers: {
                    authorization: `Bearer ${TestToken}`,
                  },
                }),
              );
              assert.strictEqual(defect.status, 500);
              const defectBody = yield* decodeInternalError(defect);
              assert.strictEqual(defectBody._tag, "ConnectorInternalError");
              assert.strictEqual(
                defectBody.message,
                "Server failed to handle the request. Check server logs for details.",
              );
              assert.match(defectBody.ref, /^err_[0-9a-f]{8}$/);
              assert.strictEqual(collector.logs.length, 1);
              assert.strictEqual(
                collector.logs[0].annotations.ref,
                defectBody.ref,
              );
              assert.strictEqual(
                collector.logs[0].annotations["http.status"],
                500,
              );

              const forbidden = yield* send(
                handler,
                makeRequest("/health?token=order-host-secret", {
                  headers: { host: "evil.example" },
                }),
              );
              assert.strictEqual(forbidden.status, 403);
              const forbiddenBody: unknown = yield* Effect.tryPromise(() =>
                forbidden.json(),
              );
              assert.deepStrictEqual(forbiddenBody, {
                _tag: "ConnectorForbidden",
                message: "Host not allowed",
                reason: "host_not_allowed",
              });
              assert.strictEqual(collector.logs.length, 2);
              assert.strictEqual(
                collector.logs[1].annotations["http.status"],
                403,
              );

              const repeat = yield* send(
                handler,
                makeRequest("/defect", {
                  headers: {
                    authorization: `Bearer ${TestToken}`,
                  },
                }),
              );
              assert.strictEqual(repeat.status, 500);
              assert.strictEqual(collector.logs.length, 3);

              const health = yield* send(handler, makeRequest("/health"));
              assert.strictEqual(health.status, 200);
              assert.strictEqual(collector.logs.length, 3);

              const serialized = JSON.stringify(collector.logs);
              assert.notInclude(serialized, "order-route-secret");
              assert.notInclude(serialized, "order-host-secret");
              assert.notInclude(serialized, TestToken);

              signatures.push({
                defectStatus: defect.status,
                defectTag: defectBody._tag,
                defectMessage: defectBody.message,
                forbiddenStatus: forbidden.status,
                forbiddenBody,
                repeatStatus: repeat.status,
                healthStatus: health.status,
              });
            }),
        );
      }

      assert.strictEqual(signatures.length, orders.length);
      const firstSignature = signatures[0];
      for (const signature of signatures) {
        assert.deepStrictEqual(signature, firstSignature);
      }
    });
  });
});
