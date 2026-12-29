import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { createConnection, createServer } from "node:net";
import { loadConnectorConfig } from "../src/config.ts";
import { makeServerLiveForToken } from "../src/server.ts";

const TestToken = "raw-security-test-token";
const TestIdentity = {
  profile: null,
  account: "123456789012",
  arn: "arn:aws:iam::123456789012:user/operator",
  defaultRegion: "eu-west-2",
} as const;

const getFreePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("Expected an inet address"));
        return;
      }
      const { port } = address;
      server.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve(port);
        }
      });
    });
  });

interface RawResponse {
  readonly status: number;
  readonly body: string;
}

const rawRequest = (
  port: number,
  target: string,
  host: string,
  headers: Readonly<Record<string, string>> = {},
): Promise<RawResponse> =>
  new Promise((resolve, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    let data = "";
    socket.setTimeout(5_000, () =>
      socket.destroy(new Error("Raw HTTP request timed out")),
    );
    socket.on("connect", () => {
      const extraHeaders = Object.entries(headers)
        .map(([name, value]) => `${name}: ${value}\r\n`)
        .join("");
      socket.write(
        `GET ${target} HTTP/1.1\r\nHost: ${host}\r\n${extraHeaders}Connection: close\r\n\r\n`,
      );
    });
    socket.on("data", (chunk) => {
      data += chunk.toString("utf8");
    });
    socket.on("end", () => {
      const match = /^HTTP\/1\.1 (\d{3})/.exec(data);
      if (!match) {
        reject(
          new Error(
            `Unexpected HTTP response: ${JSON.stringify(data.slice(0, 200))}`,
          ),
        );
        return;
      }
      const separator = data.indexOf("\r\n\r\n");
      resolve({
        status: Number(match[1]),
        body: separator === -1 ? "" : data.slice(separator + 4),
      });
    });
    socket.on("error", reject);
  });

describe("Raw HTTP security boundary", () => {
  it.live("rejects spoofed Host values and unknown paths over raw HTTP", () =>
    Effect.gen(function* () {
      const port = yield* Effect.promise(getFreePort);

      yield* Effect.gen(function* () {
        const config = yield* loadConnectorConfig({ PORT: String(port) });
        yield* Layer.build(
          makeServerLiveForToken(TestToken, config, TestIdentity),
        );

        const validHost = `127.0.0.1:${port}`;

        const spoofedHealth = yield* Effect.promise(() =>
          rawRequest(port, "/health", "evil.example"),
        );
        assert.strictEqual(spoofedHealth.status, 403);
        assert.include(spoofedHealth.body, '"message":"Host not allowed"');

        const spoofedUnknown = yield* Effect.promise(() =>
          rawRequest(port, "/does-not-exist", "evil.example"),
        );
        assert.strictEqual(spoofedUnknown.status, 403);
        assert.include(spoofedUnknown.body, '"message":"Host not allowed"');

        const unknownPath = yield* Effect.promise(() =>
          rawRequest(port, "/does-not-exist", validHost),
        );
        assert.strictEqual(unknownPath.status, 404);
      }).pipe(Effect.scoped);
    }).pipe(Effect.retry({ times: 3 })),
  );

  it.live("rejects malformed raw request targets before routing", () =>
    Effect.gen(function* () {
      const port = yield* Effect.promise(getFreePort);

      yield* Effect.gen(function* () {
        const config = yield* loadConnectorConfig({ PORT: String(port) });
        yield* Layer.build(
          makeServerLiveForToken(TestToken, config, TestIdentity),
        );

        const validHost = `127.0.0.1:${port}`;
        const malformedTargets = [
          "//evil.example/health",
          "///health",
          "/health//",
          "/health;foo=1",
          "/health#frag",
          "/health\\evil",
          "/../health",
          "/a/../health",
          "/./health",
          "/%2e%2e/health",
          "/%2E/health",
          "/%2e./health",
          "/.%2e/health",
          "/%252e%252e/health",
          `http://127.0.0.1:${port}/health`,
          "*",
        ];

        for (const target of malformedTargets) {
          const response = yield* Effect.promise(() =>
            rawRequest(port, target, validHost),
          );
          assert.strictEqual(
            response.status,
            400,
            `expected 400 for ${target}, got ${response.status}: ${response.body}`,
          );
          assert.include(response.body, '"ConnectorInvalidRequest"');
          assert.include(response.body, '"Malformed request target"');
          assert.include(response.body, '"kind":"malformed_target"');
        }

        const badHost = yield* Effect.promise(() =>
          rawRequest(port, "/health//", "evil.example"),
        );
        assert.strictEqual(badHost.status, 403);
        assert.include(badHost.body, '"reason":"host_not_allowed"');

        const badOrigin = yield* Effect.promise(() =>
          rawRequest(port, "/health//", validHost, {
            origin: "https://evil.example",
          }),
        );
        assert.strictEqual(badOrigin.status, 403);
        assert.include(badOrigin.body, '"reason":"origin_not_allowed"');
      }).pipe(Effect.scoped);
    }).pipe(Effect.retry({ times: 3 })),
  );

  it.live(
    "enforces request-site rules over raw HTTP while allowing allowlisted CORS and headerless clients",
    () =>
      Effect.gen(function* () {
        const port = yield* Effect.promise(getFreePort);

        yield* Effect.gen(function* () {
          const config = yield* loadConnectorConfig({ PORT: String(port) });
          yield* Layer.build(
            makeServerLiveForToken(TestToken, config, TestIdentity),
          );

          const validHost = `127.0.0.1:${port}`;
          const bearer = `Bearer ${TestToken}`;

          const noHeaders = yield* Effect.promise(() =>
            rawRequest(port, "/health", validHost),
          );
          assert.strictEqual(noHeaders.status, 200);

          const navigation = yield* Effect.promise(() =>
            rawRequest(port, "/connector", validHost, {
              authorization: bearer,
              origin: "http://localhost:3000",
              "sec-fetch-site": "cross-site",
              "sec-fetch-mode": "navigate",
            }),
          );
          assert.strictEqual(navigation.status, 403);
          assert.include(
            navigation.body,
            '"reason":"request_site_not_allowed"',
          );

          const sameSiteNavigation = yield* Effect.promise(() =>
            rawRequest(port, "/health", validHost, {
              "sec-fetch-site": "same-site",
              "sec-fetch-mode": "navigate",
            }),
          );
          assert.strictEqual(sameSiteNavigation.status, 403);
          assert.include(
            sameSiteNavigation.body,
            '"reason":"request_site_not_allowed"',
          );

          const allowlistedFetch = yield* Effect.promise(() =>
            rawRequest(port, "/connector", validHost, {
              authorization: bearer,
              origin: "http://localhost:3000",
              "sec-fetch-site": "cross-site",
              "sec-fetch-mode": "cors",
            }),
          );
          assert.strictEqual(allowlistedFetch.status, 200);

          const blockedFetch = yield* Effect.promise(() =>
            rawRequest(port, "/connector", validHost, {
              authorization: bearer,
              origin: "https://evil.example",
              "sec-fetch-site": "cross-site",
              "sec-fetch-mode": "cors",
            }),
          );
          assert.strictEqual(blockedFetch.status, 403);
          assert.include(blockedFetch.body, '"reason":"origin_not_allowed"');
        }).pipe(Effect.scoped);
      }).pipe(Effect.retry({ times: 3 })),
  );
});
