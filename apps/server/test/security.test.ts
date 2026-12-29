import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import packageJson from "../package.json" with { type: "json" };
import { HttpRouter, HttpServer } from "effect/http";
import type {
  ConnectorForbiddenReason,
  ConnectorUnauthorizedReason,
} from "@opencode-bazook/contracts";
import { ConnectorToken } from "../src/auth/token.ts";
import { DefaultDevWebOrigins, DefaultPort } from "../src/config.ts";
import { webRawRequestTarget } from "../src/http/request-target-adapters.ts";
import {
  makeConnectorSecurityLayer,
  makeConnectorSecurityPolicy,
} from "../src/http/security.ts";
import { AwsIdentity } from "../src/aws/identity.ts";
import { DeploymentService } from "../src/deployments/service.ts";
import { ApiLive } from "../src/server.ts";
import { UnusedDeploymentService } from "./helpers/deployment.ts";

const TestToken = "security-test-token";
const TestIdentity = {
  profile: null,
  account: "123456789012",
  arn: "arn:aws:iam::123456789012:user/operator",
  defaultRegion: "eu-west-2",
} as const;
const HostedWebOrigin = "https://app.example.test";
const AllowedOrigins = [HostedWebOrigin, ...DefaultDevWebOrigins];
const Port = DefaultPort;
const BaseUrl = `http://127.0.0.1:${Port}`;
const DefaultHost = `127.0.0.1:${Port}`;

const TestAppLayer = Layer.mergeAll(
  ApiLive,
  makeConnectorSecurityLayer(
    makeConnectorSecurityPolicy({
      host: "127.0.0.1",
      port: Port,
      allowedOrigins: AllowedOrigins,
    }),
    webRawRequestTarget,
  ),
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

const withHandler = <A, E>(f: (handler: Handler) => Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(TestAppLayer, { disableLogger: true }),
    ),
    ({ handler }) => f(handler),
    ({ dispose }) => Effect.promise(dispose),
  );

interface RequestOptions {
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly host?: string | null;
}

const makeRequest = (path: string, options: RequestOptions = {}): Request => {
  const headers: Record<string, string> = { ...options.headers };
  const host = options.host === undefined ? DefaultHost : options.host;
  if (host !== null) {
    headers.host = host;
  }
  return new Request(`${BaseUrl}${path}`, {
    method: options.method,
    headers,
  });
};

const send = (handler: Handler, request: Request) =>
  Effect.tryPromise(() => handler(request));

const forbiddenMessages: Record<ConnectorForbiddenReason, string> = {
  host_not_allowed: "Host not allowed",
  origin_not_allowed: "Origin not allowed",
  request_site_not_allowed: "Request site not allowed",
};

const expectInvalidRequest = (
  response: Response,
  kind: string,
  message: string,
) =>
  Effect.gen(function* () {
    assert.strictEqual(response.status, 400);
    assert.include(
      response.headers.get("content-type") ?? "",
      "application/json",
    );
    const body = yield* Effect.tryPromise(() => response.json());
    assert.deepStrictEqual(body, {
      _tag: "ConnectorInvalidRequest",
      message,
      kind,
    });
  });

const expectForbidden = (
  response: Response,
  reason: ConnectorForbiddenReason,
) =>
  Effect.gen(function* () {
    assert.strictEqual(response.status, 403);
    assert.include(
      response.headers.get("content-type") ?? "",
      "application/json",
    );
    const body = yield* Effect.tryPromise(() => response.json());
    assert.deepStrictEqual(body, {
      _tag: "ConnectorForbidden",
      message: forbiddenMessages[reason],
      reason,
    });
    assert.isNull(response.headers.get("access-control-allow-origin"));
    assert.isNull(response.headers.get("access-control-allow-private-network"));
  });

const expectUnauthorized = (
  response: Response,
  reason: ConnectorUnauthorizedReason,
) =>
  Effect.gen(function* () {
    assert.strictEqual(response.status, 401);
    assert.include(
      response.headers.get("content-type") ?? "",
      "application/json",
    );
    const body = yield* Effect.tryPromise(() => response.json());
    assert.deepStrictEqual(body, {
      _tag: "ConnectorUnauthorized",
      message: "Missing or invalid bearer token",
      reason,
    });
  });

describe("Connector security middleware", () => {
  it.effect("allows health on bound IPv4 and localhost Hosts", () =>
    withHandler((handler) =>
      Effect.gen(function* () {
        for (const host of [`127.0.0.1:${Port}`, `localhost:${Port}`]) {
          const response = yield* send(
            handler,
            makeRequest("/health", { host }),
          );
          assert.strictEqual(response.status, 200);
          const body = yield* Effect.tryPromise(() => response.json());
          assert.deepStrictEqual(body, { status: "ok" });
        }
      }),
    ),
  );

  it.effect(
    "rejects IPv6 loopback Host while the listener binds IPv4 only",
    () =>
      withHandler((handler) =>
        Effect.gen(function* () {
          const response = yield* send(
            handler,
            makeRequest("/health", { host: `[::1]:${Port}` }),
          );
          yield* expectForbidden(response, "host_not_allowed");
        }),
      ),
  );

  it.effect("rejects missing and spoofed Host values with typed 403 JSON", () =>
    withHandler((handler) =>
      Effect.gen(function* () {
        const missing = yield* send(
          handler,
          makeRequest("/health", { host: null }),
        );
        yield* expectForbidden(missing, "host_not_allowed");

        for (const host of [
          `evil.example:${Port}`,
          `127.0.0.1:${Port + 1}`,
          `localhost:${Port + 1}`,
          `[::1]:${Port}`,
        ]) {
          const response = yield* send(
            handler,
            makeRequest("/connector", {
              host,
              headers: {
                authorization: `Bearer ${TestToken}`,
                origin: HostedWebOrigin,
              },
            }),
          );
          yield* expectForbidden(response, "host_not_allowed");
        }
      }),
    ),
  );

  it.effect(
    "allows configured hosted and dev Origins with exact CORS headers",
    () =>
      withHandler((handler) =>
        Effect.gen(function* () {
          for (const origin of AllowedOrigins) {
            const response = yield* send(
              handler,
              makeRequest("/connector", {
                headers: {
                  authorization: `Bearer ${TestToken}`,
                  origin,
                },
              }),
            );
            assert.strictEqual(response.status, 200);
            assert.strictEqual(
              response.headers.get("access-control-allow-origin"),
              origin,
            );
            assert.strictEqual(
              response.headers.get("access-control-allow-origin") === "*",
              false,
            );
            assert.strictEqual(response.headers.get("vary"), "Origin");
            assert.isNull(
              response.headers.get("access-control-allow-credentials"),
            );
            assert.isNull(
              response.headers.get("access-control-allow-private-network"),
            );
            const body = yield* Effect.tryPromise(() => response.json());
            assert.deepStrictEqual(body, {
              name: "opencode-bazook",
              version: packageJson.version,
            });
          }
        }),
      ),
  );

  it.effect("rejects present unknown Origins before auth", () =>
    withHandler((handler) =>
      Effect.gen(function* () {
        for (const origin of [
          "https://evil.example",
          "http://localhost:5173",
          "http://127.0.0.1:5173",
        ]) {
          const protectedResponse = yield* send(
            handler,
            makeRequest("/connector", {
              headers: {
                authorization: `Bearer ${TestToken}`,
                origin,
              },
            }),
          );
          yield* expectForbidden(protectedResponse, "origin_not_allowed");

          const healthResponse = yield* send(
            handler,
            makeRequest("/health", { headers: { origin } }),
          );
          yield* expectForbidden(healthResponse, "origin_not_allowed");
        }
      }),
    ),
  );

  it.effect(
    "returns 204 preflight for allowed Origins with exact headers",
    () =>
      withHandler((handler) =>
        Effect.gen(function* () {
          const response = yield* send(
            handler,
            makeRequest("/connector", {
              method: "OPTIONS",
              headers: {
                origin: HostedWebOrigin,
                "access-control-request-method": "GET",
                "access-control-request-headers": "authorization,content-type",
              },
            }),
          );

          assert.strictEqual(response.status, 204);
          assert.strictEqual(
            response.headers.get("access-control-allow-origin"),
            HostedWebOrigin,
          );
          assert.strictEqual(response.headers.get("vary"), "Origin");
          assert.strictEqual(
            response.headers.get("access-control-allow-methods"),
            "GET, POST, DELETE, OPTIONS",
          );
          assert.strictEqual(
            response.headers.get("access-control-allow-headers"),
            "authorization,content-type",
          );
          assert.strictEqual(
            response.headers.get("access-control-max-age"),
            "600",
          );
          assert.isNull(
            response.headers.get("access-control-allow-credentials"),
          );
          assert.isNull(
            response.headers.get("access-control-allow-private-network"),
          );
        }),
      ),
  );

  it.effect("rejects disallowed preflight with 403 and no CORS headers", () =>
    withHandler((handler) =>
      Effect.gen(function* () {
        const response = yield* send(
          handler,
          makeRequest("/connector", {
            method: "OPTIONS",
            headers: {
              origin: "https://evil.example",
              "access-control-request-method": "GET",
              "access-control-request-headers": "authorization",
              "access-control-request-private-network": "true",
            },
          }),
        );

        yield* expectForbidden(response, "origin_not_allowed");
        assert.isNull(response.headers.get("access-control-allow-methods"));
        assert.isNull(response.headers.get("access-control-allow-headers"));
        assert.isNull(response.headers.get("access-control-max-age"));
        assert.isNull(response.headers.get("vary"));
      }),
    ),
  );

  it.effect("emits PNA header only for allowlisted-origin PNA requests", () =>
    withHandler((handler) =>
      Effect.gen(function* () {
        const preflight = yield* send(
          handler,
          makeRequest("/connector", {
            method: "OPTIONS",
            headers: {
              origin: HostedWebOrigin,
              "access-control-request-method": "GET",
              "access-control-request-headers": "authorization",
              "access-control-request-private-network": "true",
            },
          }),
        );
        assert.strictEqual(preflight.status, 204);
        assert.strictEqual(
          preflight.headers.get("access-control-allow-origin"),
          HostedWebOrigin,
        );
        assert.strictEqual(
          preflight.headers.get("access-control-allow-private-network"),
          "true",
        );

        const nonPnaPreflight = yield* send(
          handler,
          makeRequest("/connector", {
            method: "OPTIONS",
            headers: {
              origin: HostedWebOrigin,
              "access-control-request-method": "GET",
            },
          }),
        );
        assert.strictEqual(nonPnaPreflight.status, 204);
        assert.isNull(
          nonPnaPreflight.headers.get("access-control-allow-private-network"),
        );

        const pnaResponse = yield* send(
          handler,
          makeRequest("/health", {
            headers: {
              origin: HostedWebOrigin,
              "access-control-request-private-network": "true",
            },
          }),
        );
        assert.strictEqual(pnaResponse.status, 200);
        assert.strictEqual(
          pnaResponse.headers.get("access-control-allow-private-network"),
          "true",
        );

        const noOriginPna = yield* send(
          handler,
          makeRequest("/health", {
            headers: {
              "access-control-request-private-network": "true",
            },
          }),
        );
        assert.strictEqual(noOriginPna.status, 200);
        assert.isNull(
          noOriginPna.headers.get("access-control-allow-private-network"),
        );
      }),
    ),
  );

  it.effect("allows valid-bearer requests without Origin", () =>
    withHandler((handler) =>
      Effect.gen(function* () {
        const response = yield* send(
          handler,
          makeRequest("/connector", {
            headers: { authorization: `Bearer ${TestToken}` },
          }),
        );
        assert.strictEqual(response.status, 200);
        assert.isNull(response.headers.get("access-control-allow-origin"));
        const body = yield* Effect.tryPromise(() => response.json());
        assert.deepStrictEqual(body, {
          name: "opencode-bazook",
          version: packageJson.version,
        });
      }),
    ),
  );

  it.effect("rejects malformed raw targets before routing", () =>
    withHandler((handler) =>
      Effect.gen(function* () {
        for (const path of [
          "//evil.example/health",
          "///health",
          "/health//",
          "/health;foo=1",
          "/health#frag",
        ]) {
          const response = yield* send(
            handler,
            makeRequest(path, {
              headers: {
                authorization: `Bearer ${TestToken}`,
                origin: HostedWebOrigin,
              },
            }),
          );
          yield* expectInvalidRequest(
            response,
            "malformed_target",
            "Malformed request target",
          );
        }
      }),
    ),
  );

  it.effect(
    "rejects malformed targets without bypassing Host or Origin checks",
    () =>
      withHandler((handler) =>
        Effect.gen(function* () {
          const badHost = yield* send(
            handler,
            makeRequest("/health//", { host: "evil.example" }),
          );
          yield* expectForbidden(badHost, "host_not_allowed");

          const badOrigin = yield* send(
            handler,
            makeRequest("/health//", {
              headers: { origin: "https://evil.example" },
            }),
          );
          yield* expectForbidden(badOrigin, "origin_not_allowed");

          const badTarget = yield* send(
            handler,
            makeRequest("/health//", {
              headers: { origin: HostedWebOrigin },
            }),
          );
          yield* expectInvalidRequest(
            badTarget,
            "malformed_target",
            "Malformed request target",
          );
        }),
      ),
  );

  it.effect(
    "rejects cross-site and same-site navigations even with valid bearer and allowed origin",
    () =>
      withHandler((handler) =>
        Effect.gen(function* () {
          for (const path of [
            "/connector",
            "/health",
            "/HEALTH",
            "/%68ealth",
          ]) {
            for (const site of ["cross-site", "same-site"]) {
              const response = yield* send(
                handler,
                makeRequest(path, {
                  headers: {
                    authorization: `Bearer ${TestToken}`,
                    origin: HostedWebOrigin,
                    "sec-fetch-site": site,
                    "sec-fetch-mode": "navigate",
                    "sec-fetch-dest": "document",
                  },
                }),
              );
              yield* expectForbidden(response, "request_site_not_allowed");
            }
          }
        }),
      ),
  );

  it.effect(
    "allows allowlisted cross-site CORS fetches and preflight requests",
    () =>
      withHandler((handler) =>
        Effect.gen(function* () {
          const fetchResponse = yield* send(
            handler,
            makeRequest("/connector", {
              headers: {
                authorization: `Bearer ${TestToken}`,
                origin: HostedWebOrigin,
                "sec-fetch-site": "cross-site",
                "sec-fetch-mode": "cors",
                "sec-fetch-dest": "empty",
              },
            }),
          );
          assert.strictEqual(fetchResponse.status, 200);
          assert.strictEqual(
            fetchResponse.headers.get("access-control-allow-origin"),
            HostedWebOrigin,
          );

          const preflight = yield* send(
            handler,
            makeRequest("/connector", {
              method: "OPTIONS",
              headers: {
                origin: HostedWebOrigin,
                "access-control-request-method": "GET",
                "access-control-request-headers": "authorization",
                "sec-fetch-site": "cross-site",
                "sec-fetch-mode": "cors",
              },
            }),
          );
          assert.strictEqual(preflight.status, 204);
          assert.strictEqual(
            preflight.headers.get("access-control-allow-origin"),
            HostedWebOrigin,
          );
        }),
      ),
  );

  it.effect(
    "allows clients that send no Sec-Fetch headers with valid Host, Origin, and bearer",
    () =>
      withHandler((handler) =>
        Effect.gen(function* () {
          const hosted = yield* send(
            handler,
            makeRequest("/connector", {
              headers: {
                authorization: `Bearer ${TestToken}`,
                origin: HostedWebOrigin,
              },
            }),
          );
          assert.strictEqual(hosted.status, 200);

          const bare = yield* send(
            handler,
            makeRequest("/connector", {
              headers: { authorization: `Bearer ${TestToken}` },
            }),
          );
          assert.strictEqual(bare.status, 200);
        }),
      ),
  );

  it.effect("keeps missing and wrong bearer unauthorized without Origin", () =>
    withHandler((handler) =>
      Effect.gen(function* () {
        const missing = yield* send(handler, makeRequest("/connector"));
        yield* expectUnauthorized(missing, "missing_credential");

        const wrong = yield* send(
          handler,
          makeRequest("/connector", {
            headers: { authorization: "Bearer wrong-token" },
          }),
        );
        yield* expectUnauthorized(wrong, "invalid_credential");

        const malformed = yield* send(
          handler,
          makeRequest("/connector", {
            headers: { authorization: "Basic abc" },
          }),
        );
        yield* expectUnauthorized(malformed, "missing_credential");
      }),
    ),
  );

  it.effect("keeps health public and returns only status ok", () =>
    withHandler((handler) =>
      Effect.gen(function* () {
        const response = yield* send(
          handler,
          makeRequest("/health", {
            headers: {
              authorization: `Bearer ${TestToken}`,
            },
          }),
        );
        assert.strictEqual(response.status, 200);
        const body = yield* Effect.tryPromise(() => response.json());
        assert.deepStrictEqual(body, { status: "ok" });
      }),
    ),
  );
});
