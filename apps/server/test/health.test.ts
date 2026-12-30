import { assert, layer } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HttpClientRequest, HttpServer } from "effect/http";
import { HttpApiMiddleware, HttpApiTest } from "effect/http-api";
import { Api, ConnectorAuth } from "@opencode-bazook/contracts";
import { ConnectorAuthLive } from "../src/auth/middleware.ts";
import { ConnectorToken } from "../src/auth/token.ts";
import { DeploymentService } from "../src/deployments/service.ts";
import { schemaErrorLayer } from "../src/http/failed-request.ts";
import { SystemLive } from "../src/server.ts";
import {
  testBaseUrl,
  testHost,
  UnusedDeploymentService,
  withTestHttp,
} from "./helpers/deployment.ts";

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

  it.effect("serves health through the composed app without auth", () =>
    withTestHttp(
      { deploymentService: DeploymentService.layerOf(UnusedDeploymentService) },
      (handler) =>
        Effect.gen(function* () {
          const response = yield* Effect.tryPromise(() =>
            handler(
              new Request(testBaseUrl + "/health", {
                headers: { host: testHost },
              }),
            ),
          );
          assert.strictEqual(response.status, 200);
          const body: unknown = yield* Effect.tryPromise(() => response.json());
          assert.deepStrictEqual(body, { status: "ok" });
        }),
    ),
  );
});
