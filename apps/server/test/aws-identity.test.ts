import { assert, layer } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HttpClientRequest, HttpRouter, HttpServer } from "effect/http";
import { HttpApiMiddleware, HttpApiTest } from "effect/http-api";
import { Api, ConnectorAuth } from "@opencode-bazook/contracts";
import { ConnectorToken } from "../src/auth/token.ts";
import { AwsIdentity } from "../src/aws/identity.ts";
import { DeploymentService } from "../src/deployments/service.ts";
import { schemaErrorLayer } from "../src/http/failed-request.ts";
import { ApiLive, ConnectorApiLive } from "../src/server.ts";
import { UnusedDeploymentService } from "./helpers/deployment.ts";

const testToken = "test-connector-token";
const identity = {
  profile: "dev",
  account: "123456789012",
  arn: "arn:aws:iam::123456789012:user/operator",
  defaultRegion: "eu-west-2",
} as const;

const ConnectorServerLayer = ConnectorApiLive.pipe(
  HttpRouter.provideRequest(
    Layer.mergeAll(
      AwsIdentity.layerOf(identity),
      DeploymentService.layerOf(UnusedDeploymentService),
    ),
  ),
  Layer.provide(ConnectorToken.layerOf(testToken)),
);

const makeClient = HttpApiTest.groups(Api, ["connector"]);

const bearerClient = (token: string) =>
  HttpApiMiddleware.layerClient(ConnectorAuth, ({ next, request }) =>
    next(HttpClientRequest.bearerToken(request, token)),
  );

const missingClient = HttpApiMiddleware.layerClient(
  ConnectorAuth,
  ({ next, request }) => next(request),
);

const RawApiLayer = ApiLive.pipe(
  HttpRouter.provideRequest(
    Layer.mergeAll(
      AwsIdentity.layerOf(identity),
      DeploymentService.layerOf(UnusedDeploymentService),
    ),
  ),
  Layer.provide(ConnectorToken.layerOf(testToken)),
  Layer.provide(HttpServer.layerServices),
);

layer(
  Layer.mergeAll(
    ConnectorServerLayer,
    HttpServer.layerServices,
    schemaErrorLayer,
    AwsIdentity.layerOf(identity),
  ),
)("AwsIdentityApi", (it) => {
  it.effect("returns the cached identity for an authenticated request", () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      const response = yield* client.connector.awsIdentity();
      assert.deepStrictEqual(response, identity);
    }).pipe(Effect.provide(bearerClient(testToken))),
  );

  it.effect("rejects an unauthenticated identity request", () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      const error = yield* client.connector.awsIdentity().pipe(Effect.flip);
      assert.strictEqual(error._tag, "ConnectorUnauthorized");
    }).pipe(Effect.provide(missingClient)),
  );

  it.effect("returns typed 401 and keeps health public", () =>
    Effect.acquireUseRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(RawApiLayer, { disableLogger: true }),
      ),
      ({ handler }) =>
        Effect.gen(function* () {
          const unauthorized = yield* Effect.tryPromise(() =>
            handler(new Request("http://127.0.0.1:48456/aws/identity")),
          );
          assert.strictEqual(unauthorized.status, 401);
          const body: unknown = yield* Effect.tryPromise(() =>
            unauthorized.json(),
          );
          const tag =
            typeof body === "object" && body !== null && "_tag" in body
              ? body._tag
              : undefined;
          assert.strictEqual(tag, "ConnectorUnauthorized");

          const authorized = yield* Effect.tryPromise(() =>
            handler(
              new Request("http://127.0.0.1:48456/aws/identity", {
                headers: { Authorization: `Bearer ${testToken}` },
              }),
            ),
          );
          assert.strictEqual(authorized.status, 200);
          assert.deepStrictEqual(
            yield* Effect.tryPromise(() => authorized.json()),
            identity,
          );

          const health = yield* Effect.tryPromise(() =>
            handler(new Request("http://127.0.0.1:48456/health")),
          );
          assert.strictEqual(health.status, 200);
        }),
      ({ dispose }) => Effect.promise(dispose),
    ),
  );
});
