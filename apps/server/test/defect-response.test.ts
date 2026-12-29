import { assert, describe, it } from "@effect/vitest";
import { Cause, Effect, Layer, Logger, References, Schema } from "effect";
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http";
import { ConnectorInternalError } from "@opencode-bazook/contracts";
import { ConnectorToken } from "../src/auth/token.ts";
import { AwsIdentity } from "../src/aws/identity.ts";
import { DeploymentService } from "../src/deployments/service.ts";
import { failedRequestLayer } from "../src/http/failed-request.ts";
import { ApiLive } from "../src/server.ts";
import { UnusedDeploymentService } from "./helpers/deployment.ts";

const TestToken = "defect-test-token";
const TestIdentity = {
  profile: null,
  account: "123456789012",
  arn: "arn:aws:iam::123456789012:user/operator",
  defaultRegion: "eu-west-2",
} as const;
const BaseUrl = "http://127.0.0.1:48456";

interface CapturedLog {
  readonly annotations: Readonly<Record<string, unknown>>;
  readonly cause: string;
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
      message: Array.isArray(options.message)
        ? options.message
            .map((part) => (typeof part === "string" ? part : String(part)))
            .join(" ")
        : String(options.message),
    });
  });
  return { logs, layer: Logger.layer([logger]) };
};

const makeAppLayer = (loggerLayer: Layer.Layer<never>) =>
  Layer.mergeAll(
    ApiLive,
    failedRequestLayer,
    HttpRouter.add("GET", "/defect", Effect.die(new Error("boom"))),
    HttpRouter.add(
      "GET",
      "/explicit-response",
      Effect.die(HttpServerResponse.text("explicit response", { status: 503 })),
    ),
    HttpRouter.add(
      "GET",
      "/secret-defect",
      Effect.die(
        new Error(
          `Authorization: Bearer ${TestToken} at /connector?token=leaked-query-secret&api_key=leaked-api-key`,
        ),
      ),
    ),
    loggerLayer,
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

const send = (handler: Handler, path: string, init?: RequestInit) =>
  Effect.tryPromise(() => handler(new Request(BaseUrl + path, init)));

describe("Defect response middleware", () => {
  it.effect("returns a typed 500 with a ref and logs a redacted route", () => {
    const collector = makeLogCollector();
    return withHandler(makeAppLayer(collector.layer), (handler) =>
      Effect.gen(function* () {
        const response = yield* send(
          handler,
          "/defect?Signature=top-secret&port=48456",
          {
            headers: {
              authorization: `Bearer ${TestToken}`,
            },
          },
        );

        assert.strictEqual(response.status, 500);
        assert.include(
          response.headers.get("content-type") ?? "",
          "application/json",
        );
        const body = yield* Effect.tryPromise(() => response.json()).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(ConnectorInternalError)),
        );
        assert.instanceOf(body, ConnectorInternalError);
        assert.strictEqual(body._tag, "ConnectorInternalError");
        assert.strictEqual(
          body.message,
          "Server failed to handle the request. Check server logs for details.",
        );
        assert.match(body.ref, /^err_[0-9a-f]{8}$/);
        assert.notInclude(JSON.stringify(body), "boom");

        assert.strictEqual(collector.logs.length, 1);
        const log = collector.logs[0];
        assert.strictEqual(log.annotations.ref, body.ref);
        assert.strictEqual(
          log.annotations.route,
          "GET /defect?Signature=REDACTED&port=48456",
        );
        const serialized = JSON.stringify(collector.logs);
        assert.notInclude(serialized, "top-secret");
        assert.notInclude(serialized, TestToken);
      }),
    );
  });

  it.effect(
    "preserves unknown routes, declared errors, and explicit responses",
    () => {
      const collector = makeLogCollector();
      return withHandler(makeAppLayer(collector.layer), (handler) =>
        Effect.gen(function* () {
          const missing = yield* send(handler, "/does-not-exist");
          assert.strictEqual(missing.status, 404);

          const unauthorized = yield* send(handler, "/connector");
          assert.strictEqual(unauthorized.status, 401);
          const unauthorizedBody = yield* Effect.tryPromise(() =>
            unauthorized.json(),
          );
          assert.deepStrictEqual(unauthorizedBody, {
            _tag: "ConnectorUnauthorized",
            message: "Missing or invalid bearer token",
            reason: "missing_credential",
          });

          const explicit = yield* send(handler, "/explicit-response");
          assert.strictEqual(explicit.status, 503);
          const explicitBody = yield* Effect.tryPromise(() => explicit.text());
          assert.strictEqual(explicitBody, "explicit response");

          assert.strictEqual(collector.logs.length, 3);
          assert.strictEqual(collector.logs[0].annotations["http.status"], 404);
          assert.strictEqual(
            collector.logs[0].annotations["http.url"],
            "/does-not-exist",
          );
          assert.strictEqual(collector.logs[1].annotations["http.status"], 401);
          assert.strictEqual(
            collector.logs[1].annotations["http.url"],
            "/connector",
          );
          assert.strictEqual(collector.logs[2].annotations["http.status"], 503);
          assert.strictEqual(
            collector.logs[2].annotations["http.url"],
            "/explicit-response",
          );
          assert.strictEqual(collector.logs[2].message, "request failed");
        }),
      );
    },
  );

  it.effect(
    "redacts token-bearing causes and query values from authenticated request logs",
    () => {
      const collector = makeLogCollector();
      return withHandler(makeAppLayer(collector.layer), (handler) =>
        Effect.gen(function* () {
          const response = yield* send(handler, "/secret-defect", {
            headers: {
              authorization: `Bearer ${TestToken}`,
            },
          });
          assert.strictEqual(response.status, 500);

          assert.strictEqual(collector.logs.length, 1);
          const serialized = JSON.stringify(collector.logs);
          assert.notInclude(serialized, TestToken);
          assert.notInclude(serialized, "leaked-query-secret");
          assert.notInclude(serialized, "leaked-api-key");
          assert.include(serialized, "REDACTED");
        }),
      );
    },
  );
});
