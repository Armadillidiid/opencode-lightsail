import { assert, layer } from "@effect/vitest";
import { Effect, Layer } from "effect";
import packageJson from "../package.json" with { type: "json" };
import { HttpClientRequest, HttpRouter, HttpServer } from "effect/http";
import { HttpApiMiddleware, HttpApiTest } from "effect/http-api";
import {
  Api,
  ConnectorAuth,
  ConnectorUnauthorized,
} from "@opencode-bazook/contracts";
import { unauthorizedMessage } from "../src/auth/middleware.ts";
import { ConnectorToken } from "../src/auth/token.ts";
import { schemaErrorLayer } from "../src/http/errors.ts";
import { ApiLive, ConnectorApiLive } from "../src/server.ts";

const testToken = "test-connector-token";

const ConnectorServerLayer = ConnectorApiLive.pipe(
  Layer.provide(ConnectorToken.layerOf(testToken)),
);

const makeClient = HttpApiTest.groups(Api, ["connector"]);

const bearerClient = (token: string) =>
  HttpApiMiddleware.layerClient(ConnectorAuth, ({ next, request }) =>
    next(HttpClientRequest.bearerToken(request, token)),
  );

const headerClient = (header: string) =>
  HttpApiMiddleware.layerClient(ConnectorAuth, ({ next, request }) =>
    next(HttpClientRequest.setHeader(request, "authorization", header)),
  );

const missingClient = HttpApiMiddleware.layerClient(
  ConnectorAuth,
  ({ next, request }) => next(request),
);

const RawApiLayer = ApiLive.pipe(
  Layer.provide(ConnectorToken.layerOf(testToken)),
  Layer.provide(HttpServer.layerServices),
);

const expectUnauthorized = (
  effect: Effect.Effect<
    { readonly name: string; readonly version: string },
    unknown,
    never
  >,
) =>
  Effect.gen(function* () {
    const error = yield* effect.pipe(Effect.flip);

    if (!(error instanceof ConnectorUnauthorized)) {
      return yield* Effect.die("Expected ConnectorUnauthorized");
    }

    assert.strictEqual(error._tag, "ConnectorUnauthorized");
    assert.strictEqual(error.message, unauthorizedMessage);
    assert.notInclude(error.message, testToken);
    assert.notInclude(error.message, "wrong-token");
  });

layer(
  Layer.mergeAll(
    ConnectorServerLayer,
    HttpServer.layerServices,
    schemaErrorLayer,
  ),
)("ConnectorApi", (it) => {
  it.effect("returns descriptor with a valid bearer token", () =>
    Effect.gen(function* () {
      const client = yield* makeClient;

      const descriptor = yield* client.connector.describe();

      assert.deepStrictEqual(descriptor, {
        name: "opencode-bazook",
        version: packageJson.version,
      });
    }).pipe(Effect.provide(bearerClient(testToken))),
  );

  it.effect("accepts a case-insensitive Bearer scheme", () =>
    Effect.gen(function* () {
      const client = yield* makeClient;

      const descriptor = yield* client.connector.describe();

      assert.deepStrictEqual(descriptor, {
        name: "opencode-bazook",
        version: packageJson.version,
      });
    }).pipe(Effect.provide(headerClient(`bearer   ${testToken}`))),
  );

  it.effect("rejects a missing authorization header", () =>
    Effect.gen(function* () {
      const client = yield* makeClient;

      yield* expectUnauthorized(client.connector.describe());
    }).pipe(Effect.provide(missingClient)),
  );

  it.effect.each([
    "Bearer",
    "Bearer ",
    `Basic ${testToken}`,
    "Token test-connector-token",
    `Bearer ${testToken} extra`,
    `Bearer ${testToken}, Bearer ${testToken}`,
  ])("rejects malformed authorization header %j", (header) =>
    Effect.gen(function* () {
      const client = yield* makeClient;

      yield* expectUnauthorized(client.connector.describe());
    }).pipe(Effect.provide(headerClient(header))),
  );

  it.effect("rejects a wrong bearer token", () =>
    Effect.gen(function* () {
      const client = yield* makeClient;

      yield* expectUnauthorized(client.connector.describe());
    }).pipe(Effect.provide(bearerClient("wrong-token"))),
  );

  it.effect("returns a typed 401 JSON response and keeps health public", () =>
    Effect.acquireUseRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(RawApiLayer, { disableLogger: true }),
      ),
      ({ handler }) =>
        Effect.gen(function* () {
          const unauthorized = yield* Effect.tryPromise(() =>
            handler(
              new Request("http://127.0.0.1:48456/connector", {
                headers: { Authorization: "Bearer wrong-token" },
              }),
            ),
          );
          assert.strictEqual(unauthorized.status, 401);
          assert.include(
            unauthorized.headers.get("content-type") ?? "",
            "application/json",
          );
          const unauthorizedBody = yield* Effect.tryPromise(() =>
            unauthorized.text(),
          );
          assert.include(unauthorizedBody, "ConnectorUnauthorized");
          assert.notInclude(unauthorizedBody, testToken);
          assert.notInclude(unauthorizedBody, "wrong-token");

          const health = yield* Effect.tryPromise(() =>
            handler(new Request("http://127.0.0.1:48456/health")),
          );
          assert.strictEqual(health.status, 200);
          const healthBody = yield* Effect.tryPromise(() => health.json());
          assert.deepStrictEqual(healthBody, { status: "ok" });
        }),
      ({ dispose }) => Effect.promise(dispose),
    ),
  );
});
