import { assert, layer } from "@effect/vitest";
import { Effect, Layer } from "effect";
import packageJson from "../package.json" with { type: "json" };
import { HttpClientRequest, HttpRouter, HttpServer } from "effect/http";
import { HttpApiMiddleware, HttpApiTest } from "effect/http-api";
import {
  Api,
  ConnectorAuth,
  ConnectorUnauthorized,
  type ConnectorUnauthorizedReason,
} from "@opencode-bazook/contracts";
import { unauthorizedMessage } from "../src/auth/middleware.ts";
import { ConnectorToken } from "../src/auth/token.ts";
import { AwsIdentity } from "../src/aws/identity.ts";
import { DeploymentService } from "../src/deployments/service.ts";
import { schemaErrorLayer } from "../src/http/failed-request.ts";
import { ApiLive, ConnectorApiLive } from "../src/server.ts";
import { UnusedDeploymentService } from "./helpers/deployment.ts";

const testToken = "test-connector-token";
const testIdentity = {
  profile: null,
  account: "123456789012",
  arn: "arn:aws:iam::123456789012:user/operator",
  defaultRegion: "eu-west-2",
} as const;

const ConnectorServerLayer = ConnectorApiLive.pipe(
  HttpRouter.provideRequest(
    Layer.mergeAll(
      AwsIdentity.layerOf(testIdentity),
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

const headerClient = (header: string) =>
  HttpApiMiddleware.layerClient(ConnectorAuth, ({ next, request }) =>
    next(HttpClientRequest.setHeader(request, "authorization", header)),
  );

const missingClient = HttpApiMiddleware.layerClient(
  ConnectorAuth,
  ({ next, request }) => next(request),
);

const RawApiLayer = ApiLive.pipe(
  HttpRouter.provideRequest(
    Layer.mergeAll(
      AwsIdentity.layerOf(testIdentity),
      DeploymentService.layerOf(UnusedDeploymentService),
    ),
  ),
  Layer.provide(ConnectorToken.layerOf(testToken)),
  Layer.provide(HttpServer.layerServices),
);

const expectUnauthorized = (
  effect: Effect.Effect<
    { readonly name: string; readonly version: string },
    unknown,
    never
  >,
  reason: ConnectorUnauthorizedReason,
) =>
  Effect.gen(function* () {
    const error = yield* effect.pipe(Effect.flip);

    if (!(error instanceof ConnectorUnauthorized)) {
      return yield* Effect.die("Expected ConnectorUnauthorized");
    }

    assert.strictEqual(error._tag, "ConnectorUnauthorized");
    assert.strictEqual(error.message, unauthorizedMessage);
    assert.strictEqual(error.reason, reason);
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

      yield* expectUnauthorized(
        client.connector.describe(),
        "missing_credential",
      );
    }).pipe(Effect.provide(missingClient)),
  );

  it.effect.each([
    ["Bearer", "missing_credential"],
    ["Bearer ", "missing_credential"],
    [`Basic ${testToken}`, "missing_credential"],
    ["Token test-connector-token", "missing_credential"],
    [`Bearer ${testToken} extra`, "invalid_credential"],
    [`Bearer ${testToken}, Bearer ${testToken}`, "invalid_credential"],
  ] as const)("rejects malformed authorization header %j", ([header, reason]) =>
    Effect.gen(function* () {
      const client = yield* makeClient;

      yield* expectUnauthorized(client.connector.describe(), reason);
    }).pipe(Effect.provide(headerClient(header))),
  );

  it.effect("rejects a wrong bearer token", () =>
    Effect.gen(function* () {
      const client = yield* makeClient;

      yield* expectUnauthorized(
        client.connector.describe(),
        "invalid_credential",
      );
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
          const unauthorizedJson: unknown = JSON.parse(unauthorizedBody);
          assert.deepStrictEqual(unauthorizedJson, {
            _tag: "ConnectorUnauthorized",
            message: unauthorizedMessage,
            reason: "invalid_credential",
          });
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
