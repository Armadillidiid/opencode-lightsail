import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Logger, References, Schema } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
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
import {
  failedRequestLayer,
  schemaErrorLayer,
  truncateSchemaReason,
} from "../src/http/failed-request.ts";

const BaseUrl = "http://127.0.0.1:48456";

const EchoPayload = Schema.Struct({ count: Schema.Number });

const UnencodableString = Schema.String.check(
  Schema.makeFilter(() => false, { message: "cannot encode" }),
);

const TestApi = HttpApi.make("test")
  .add(
    HttpApiGroup.make("test", { topLevel: true }).add(
      HttpApiEndpoint.post("echo", "/echo", {
        payload: EchoPayload,
        success: EchoPayload,
      }),
      HttpApiEndpoint.get("broken", "/broken", {
        success: UnencodableString,
      }),
    ),
  )
  .middleware(ConnectorSchemaError);

const TestHandlers = HttpApiBuilder.group(TestApi, "test", (handlers) =>
  handlers.handleAll({
    echo: ({ payload }) => Effect.succeed(payload),
    broken: () => Effect.succeed("ok"),
  }),
);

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

const makeTestAppLayer = (
  loggerLayer: Layer.Layer<never>,
): Layer.Layer<never, never, HttpRouter.HttpRouter> =>
  HttpApiBuilder.layer(TestApi).pipe(
    Layer.provide(TestHandlers.pipe(Layer.provide(schemaErrorLayer))),
    Layer.merge(failedRequestLayer),
    Layer.merge(loggerLayer),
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

const sendJson = (
  handler: Handler,
  path: string,
  body: unknown,
  method = "POST",
) =>
  Effect.tryPromise(() =>
    handler(
      new Request(BaseUrl + path, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    ),
  );

describe("Schema error middleware", () => {
  it("truncates long schema reasons", () => {
    assert.strictEqual(truncateSchemaReason("short"), "short");
    const long = "x".repeat(1100);
    assert.strictEqual(
      truncateSchemaReason(long),
      "x".repeat(1024) + "... (76 more chars)",
    );
  });

  it.effect(
    "returns a typed 400 with a bounded reason for bad requests",
    () => {
      const collector = makeLogCollector();
      return withHandler(makeTestAppLayer(collector.layer), (handler) =>
        Effect.gen(function* () {
          const invalid = yield* sendJson(handler, "/echo", { count: "nope" });
          assert.strictEqual(invalid.status, 400);
          assert.include(
            invalid.headers.get("content-type") ?? "",
            "application/json",
          );
          const invalidBody = yield* Effect.tryPromise(() =>
            invalid.json(),
          ).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(ConnectorInvalidRequest)),
          );
          assert.instanceOf(invalidBody, ConnectorInvalidRequest);
          assert.strictEqual(invalidBody._tag, "ConnectorInvalidRequest");
          assert.strictEqual(invalidBody.kind, "Payload");
          assert.isString(invalidBody.message);
          assert.include(invalidBody.message, "Expected");

          assert.strictEqual(collector.logs.length, 1);
          const invalidLog = collector.logs[0];
          assert.strictEqual(invalidLog.level, "Error");
          assert.strictEqual(invalidLog.message, "schema rejection");
          assert.strictEqual(invalidLog.annotations["http.method"], "POST");
          assert.strictEqual(invalidLog.annotations["http.url"], "/echo");
          assert.strictEqual(invalidLog.annotations["http.status"], 400);
          assert.strictEqual(invalidLog.annotations.kind, "Payload");
          assert.strictEqual(typeof invalidLog.annotations.reason, "string");

          const longInvalid = yield* sendJson(handler, "/echo", {
            count: "x".repeat(2000),
          });
          assert.strictEqual(longInvalid.status, 400);
          const longInvalidBody = yield* Effect.tryPromise(() =>
            longInvalid.json(),
          ).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(ConnectorInvalidRequest)),
          );
          assert.instanceOf(longInvalidBody, ConnectorInvalidRequest);
          assert.strictEqual(longInvalidBody._tag, "ConnectorInvalidRequest");
          assert.include(longInvalidBody.message, "Expected");
          assert.isAtMost(longInvalidBody.message.length, 1024 + 32);

          assert.strictEqual(collector.logs.length, 2);
          const longInvalidLog = collector.logs[1];
          assert.strictEqual(longInvalidLog.level, "Error");
          assert.strictEqual(longInvalidLog.message, "schema rejection");
          assert.strictEqual(longInvalidLog.annotations["http.method"], "POST");
          assert.strictEqual(longInvalidLog.annotations["http.url"], "/echo");
          assert.strictEqual(longInvalidLog.annotations["http.status"], 400);
          assert.strictEqual(longInvalidLog.annotations.kind, "Payload");
          assert.strictEqual(
            typeof longInvalidLog.annotations.reason,
            "string",
          );

          const valid = yield* sendJson(handler, "/echo", { count: 2 });
          assert.strictEqual(valid.status, 200);
          const validBody = yield* Effect.tryPromise(() => valid.json());
          assert.deepStrictEqual(validBody, { count: 2 });
          assert.strictEqual(collector.logs.length, 2);
        }),
      );
    },
  );

  it.effect(
    "returns a logged typed 500 without leaking response encoder details",
    () => {
      const collector = makeLogCollector();
      return withHandler(makeTestAppLayer(collector.layer), (handler) =>
        Effect.gen(function* () {
          const response = yield* sendJson(
            handler,
            "/broken",
            undefined,
            "GET",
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
            "Server failed to encode its response. Check server logs for details.",
          );
          assert.match(body.ref, /^err_[0-9a-f]{8}$/);
          assert.notInclude(JSON.stringify(body), "cannot encode");
          assert.notInclude(JSON.stringify(body), "Expected string");

          assert.strictEqual(collector.logs.length, 1);
          const encodeLog = collector.logs[0];
          assert.strictEqual(encodeLog.level, "Error");
          assert.strictEqual(encodeLog.message, "failed to encode response");
          assert.strictEqual(encodeLog.annotations["http.method"], "GET");
          assert.strictEqual(encodeLog.annotations["http.url"], "/broken");
          assert.strictEqual(encodeLog.annotations["http.status"], 500);
          assert.strictEqual(encodeLog.annotations.ref, body.ref);
          assert.strictEqual(encodeLog.annotations.kind, "Body");
          assert.strictEqual(encodeLog.annotations.endpoint, "test.broken");
          assert.strictEqual(encodeLog.annotations.route, "GET /broken");
          assert.strictEqual(typeof encodeLog.annotations.reason, "string");
          assert.include(String(encodeLog.annotations.reason), "cannot encode");
        }),
      );
    },
  );
});
