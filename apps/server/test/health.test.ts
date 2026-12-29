import { assert, layer } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HttpClientRequest, HttpServer } from "effect/http";
import { HttpApiMiddleware, HttpApiTest } from "effect/http-api";
import { Api, ConnectorAuth } from "@opencode-bazook/contracts";
import { ConnectorAuthLive } from "../src/auth/middleware.ts";
import { ConnectorToken } from "../src/auth/token.ts";
import { schemaErrorLayer } from "../src/http/failed-request.ts";
import { SystemLive } from "../src/server.ts";

const makeClient = HttpApiTest.groups(Api, ["system"]);

const ConnectorAuthTestLive = ConnectorAuthLive.pipe(
  Layer.provide(ConnectorToken.layerOf("health-test-token")),
);

const NoAuthClient = HttpApiMiddleware.layerClient(
  ConnectorAuth,
  ({ next, request }) =>
    next(HttpClientRequest.removeHeader(request, "authorization")),
);

layer(
  Layer.mergeAll(
    SystemLive,
    ConnectorAuthTestLive,
    HttpServer.layerServices,
    schemaErrorLayer,
  ),
)("SystemApi", (it) => {
  it.effect("returns healthy status", () =>
    Effect.gen(function* () {
      const client = yield* makeClient;

      const health = yield* client.health();

      assert.deepStrictEqual(health, { status: "ok" });
    }).pipe(Effect.provide(NoAuthClient)),
  );
});
