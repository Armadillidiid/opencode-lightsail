import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Logger, References } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { ConnectorPasswordRevealUnavailable } from "@opencode-bazook/contracts";
import { ConnectorToken } from "../src/auth/token.ts";
import { DefaultDevWebOrigins, DefaultPort } from "../src/config.ts";
import {
  DeploymentService,
  type DeploymentServiceService,
} from "../src/deployments/service.ts";
import { defectResponseLayer } from "../src/http/errors.ts";
import { UrlRedactionLive } from "../src/http/logging.ts";
import { webRawRequestTarget } from "../src/http/request-target-adapters.ts";
import {
  makeConnectorSecurityLayer,
  makeConnectorSecurityPolicy,
} from "../src/http/security.ts";
import { AwsIdentity } from "../src/aws/identity.ts";
import { ApiLive } from "../src/server.ts";
import { UnusedDeploymentService } from "./helpers/deployment.ts";

const TestToken = "request-logging-test-token";
const TestIdentity = {
  profile: null,
  account: "123456789012",
  arn: "arn:aws:iam::123456789012:user/operator",
  defaultRegion: "eu-west-2",
} as const;
const HostedWebOrigin = "https://app.example.test";
const Port = DefaultPort;
const BaseUrl = `http://127.0.0.1:${Port}`;

interface CapturedLog {
  readonly annotations: Readonly<Record<string, unknown>>;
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

const makeAppLayer = (
  loggerLayer: Layer.Layer<never>,
  service: DeploymentServiceService = UnusedDeploymentService,
) =>
  Layer.mergeAll(
    ApiLive,
    makeConnectorSecurityLayer(
      makeConnectorSecurityPolicy({
        host: "127.0.0.1",
        port: Port,
        allowedOrigins: [HostedWebOrigin, ...DefaultDevWebOrigins],
      }),
      webRawRequestTarget,
    ),
    defectResponseLayer,
    UrlRedactionLive,
    loggerLayer,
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

const request = (
  path: string,
  options: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
  } = {},
): Request =>
  new Request(BaseUrl + path, {
    method: options.method,
    headers: {
      host: `127.0.0.1:${Port}`,
      ...options.headers,
    },
  });

describe("Error-response request logging", () => {
  it.effect(
    "logs failed requests with redacted URLs and never logs headers or tokens",
    () => {
      const collector = makeLogCollector();
      return withHandler(makeAppLayer(collector.layer), (handler) =>
        Effect.gen(function* () {
          const unauthorized = yield* Effect.tryPromise(() =>
            handler(
              request(
                "/connector?token=query-secret&api_key=api-key-secret&port=48456",
                {
                  headers: {
                    authorization: "Bearer leaked-bearer-token",
                    cookie: "session=cookie-secret",
                  },
                },
              ),
            ),
          );
          assert.strictEqual(unauthorized.status, 401);

          assert.strictEqual(collector.logs.length, 1);
          const log = collector.logs[0];
          assert.strictEqual(log.level, "Error");
          assert.strictEqual(log.message, "request failed");
          assert.strictEqual(log.annotations["http.method"], "GET");
          assert.strictEqual(
            log.annotations["http.url"],
            "/connector?token=REDACTED&api_key=REDACTED&port=48456",
          );
          assert.strictEqual(log.annotations["http.status"], 401);
          const serialized = JSON.stringify(collector.logs);
          assert.notInclude(serialized, "leaked-bearer-token");
          assert.notInclude(serialized, "query-secret");
          assert.notInclude(serialized, "api-key-secret");
          assert.notInclude(serialized, "cookie-secret");

          const healthy = yield* Effect.tryPromise(() =>
            handler(
              request("/connector?token=query-secret", {
                headers: { authorization: `Bearer ${TestToken}` },
              }),
            ),
          );
          assert.strictEqual(healthy.status, 200);
          assert.strictEqual(collector.logs.length, 1);
          assert.notInclude(JSON.stringify(collector.logs), TestToken);
        }),
      );
    },
  );

  it.effect("logs Host and Origin rejections with redacted URLs", () => {
    const collector = makeLogCollector();
    return withHandler(makeAppLayer(collector.layer), (handler) =>
      Effect.gen(function* () {
        const forbiddenHost = yield* Effect.tryPromise(() =>
          handler(
            request("/health?token=host-secret", {
              headers: { host: "evil.example" },
            }),
          ),
        );
        assert.strictEqual(forbiddenHost.status, 403);

        const forbiddenOrigin = yield* Effect.tryPromise(() =>
          handler(
            request("/health?token=origin-secret", {
              headers: {
                origin: "https://evil.example",
                cookie: "session=cookie-secret",
              },
            }),
          ),
        );
        assert.strictEqual(forbiddenOrigin.status, 403);

        assert.strictEqual(collector.logs.length, 2);
        assert.strictEqual(
          collector.logs[0].annotations["http.url"],
          "/health?token=REDACTED",
        );
        assert.strictEqual(collector.logs[0].annotations["http.status"], 403);
        assert.strictEqual(
          collector.logs[1].annotations["http.url"],
          "/health?token=REDACTED",
        );
        assert.strictEqual(collector.logs[1].annotations["http.status"], 403);
        const serialized = JSON.stringify(collector.logs);
        assert.notInclude(serialized, "host-secret");
        assert.notInclude(serialized, "origin-secret");
        assert.notInclude(serialized, "evil.example");
        assert.notInclude(serialized, "cookie-secret");
      }),
    );
  });

  it.effect(
    "logs malformed-target and request-site rejections with redacted URLs",
    () => {
      const collector = makeLogCollector();
      return withHandler(makeAppLayer(collector.layer), (handler) =>
        Effect.gen(function* () {
          const malformed = yield* Effect.tryPromise(() =>
            handler(request("//evil.example/health?token=target-secret")),
          );
          assert.strictEqual(malformed.status, 400);

          const navigation = yield* Effect.tryPromise(() =>
            handler(
              request("/connector?token=site-secret", {
                headers: {
                  authorization: `Bearer ${TestToken}`,
                  "sec-fetch-site": "cross-site",
                  "sec-fetch-mode": "navigate",
                },
              }),
            ),
          );
          assert.strictEqual(navigation.status, 403);

          assert.strictEqual(collector.logs.length, 2);
          assert.strictEqual(
            collector.logs[0].annotations["http.url"],
            "//evil.example/health?token=REDACTED",
          );
          assert.strictEqual(collector.logs[0].annotations["http.status"], 400);
          assert.strictEqual(
            collector.logs[1].annotations["http.url"],
            "/connector?token=REDACTED",
          );
          assert.strictEqual(collector.logs[1].annotations["http.status"], 403);
          const serialized = JSON.stringify(collector.logs);
          assert.notInclude(serialized, "target-secret");
          assert.notInclude(serialized, "site-secret");
          assert.notInclude(serialized, TestToken);
        }),
      );
    },
  );

  it.effect(
    "never logs revealed passwords or response bodies for reveal requests",
    () => {
      const collector = makeLogCollector();
      const secret = "reveal-response-secret-value";
      let calls = 0;
      const service: DeploymentServiceService = {
        ...UnusedDeploymentService,
        revealPassword: () => {
          calls += 1;
          if (calls === 1) {
            return Effect.succeed({ password: secret });
          }
          return Effect.fail(
            new ConnectorPasswordRevealUnavailable({
              message: "Password reveal is no longer available",
              reason: "already_revealed",
            }),
          );
        },
      };
      return withHandler(makeAppLayer(collector.layer, service), (handler) =>
        Effect.gen(function* () {
          const revealRequest = () =>
            request("/deployments/dep-1/password/reveal", {
              method: "POST",
              headers: {
                authorization: `Bearer ${TestToken}`,
                origin: HostedWebOrigin,
              },
            });

          const first = yield* Effect.tryPromise(() =>
            handler(revealRequest()),
          );
          assert.strictEqual(first.status, 200);
          const body: unknown = yield* Effect.tryPromise(() => first.json());
          assert.deepStrictEqual(body, { password: secret });
          assert.strictEqual(collector.logs.length, 0);

          const second = yield* Effect.tryPromise(() =>
            handler(revealRequest()),
          );
          assert.strictEqual(second.status, 409);
          assert.strictEqual(collector.logs.length, 1);
          const log = collector.logs[0];
          assert.strictEqual(log.level, "Error");
          assert.strictEqual(log.annotations["http.method"], "POST");
          assert.strictEqual(
            log.annotations["http.url"],
            "/deployments/dep-1/password/reveal",
          );
          assert.strictEqual(log.annotations["http.status"], 409);
          const serializedLogs = JSON.stringify(collector.logs);
          assert.notInclude(serializedLogs, secret);
          assert.notInclude(serializedLogs, "already revealed");
          assert.notInclude(serializedLogs, TestToken);
        }),
      );
    },
  );

  it.effect("logs route-not-found responses with redacted URLs", () => {
    const collector = makeLogCollector();
    return withHandler(makeAppLayer(collector.layer), (handler) =>
      Effect.gen(function* () {
        const missing = yield* Effect.tryPromise(() =>
          handler(request("/does-not-exist?token=missing-secret")),
        );
        assert.strictEqual(missing.status, 404);

        assert.strictEqual(collector.logs.length, 1);
        const log = collector.logs[0];
        assert.strictEqual(log.level, "Error");
        assert.strictEqual(log.annotations["http.method"], "GET");
        assert.strictEqual(
          log.annotations["http.url"],
          "/does-not-exist?token=REDACTED",
        );
        assert.strictEqual(log.annotations["http.status"], 404);
        assert.notInclude(JSON.stringify(collector.logs), "missing-secret");
      }),
    );
  });
});
