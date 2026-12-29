import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { createServer } from "node:net";
import {
  configProviderFromEnv,
  DefaultPort,
  loadConnectorConfig,
  PortConfig,
} from "../src/config.ts";
import { makeServerLiveForToken } from "../src/server.ts";

const TestIdentity = {
  profile: null,
  account: "123456789012",
  arn: "arn:aws:iam::123456789012:user/operator",
  defaultRegion: "eu-west-2",
} as const;

const parsePort = (env: Record<string, string>) =>
  PortConfig.parse(configProviderFromEnv(env));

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

describe("PortConfig", () => {
  it.effect("defaults to 48456 when PORT is unset", () =>
    Effect.gen(function* () {
      const port = yield* parsePort({});

      assert.strictEqual(port, DefaultPort);
    }),
  );

  it.effect("accepts a valid PORT override", () =>
    Effect.gen(function* () {
      const port = yield* parsePort({ PORT: "51000" });

      assert.strictEqual(port, 51000);
    }),
  );

  it.effect.each(["1", "65535"])("accepts boundary PORT %s", (value) =>
    Effect.gen(function* () {
      const port = yield* parsePort({ PORT: value });

      assert.strictEqual(port, Number(value));
    }),
  );

  it.effect.each([
    {
      value: "abc",
      expected: "Expected a string representing a finite number",
    },
    { value: "", expected: "Expected a string representing a finite number" },
    { value: "0", expected: "Expected a value between 1 and 65535" },
    { value: "-1", expected: "Expected a value between 1 and 65535" },
    { value: "65536", expected: "Expected a value between 1 and 65535" },
    { value: "12.5", expected: "Expected an integer" },
  ])("rejects invalid PORT $value", ({ value, expected }) =>
    Effect.gen(function* () {
      const error = yield* parsePort({ PORT: value }).pipe(Effect.flip);

      assert.strictEqual(error._tag, "ConfigError");
      assert.include(error.message, "PORT");
      assert.include(error.message, expected);
    }),
  );

  it.effect("fails config loading for an invalid PORT", () =>
    Effect.gen(function* () {
      const error = yield* loadConnectorConfig({ PORT: "abc" }).pipe(
        Effect.flip,
      );

      assert.strictEqual(error._tag, "ConfigError");
      assert.include(error.message, "PORT");
    }),
  );

  it.effect("fails config loading for an empty PORT", () =>
    Effect.gen(function* () {
      const error = yield* loadConnectorConfig({ PORT: "" }).pipe(Effect.flip);

      assert.strictEqual(error._tag, "ConfigError");
      assert.include(error.message, "PORT");
    }),
  );

  it.live("serves health on the port from resolved config", () =>
    Effect.gen(function* () {
      const port = yield* Effect.promise(getFreePort);

      yield* Effect.gen(function* () {
        const config = yield* loadConnectorConfig({ PORT: String(port) });
        yield* Layer.build(
          makeServerLiveForToken("port-test-token", config, TestIdentity),
        );

        const response = yield* Effect.tryPromise(() =>
          fetch(`http://127.0.0.1:${port}/health`, {
            signal: AbortSignal.timeout(5_000),
          }),
        );
        assert.strictEqual(response.status, 200);

        const body = yield* Effect.tryPromise(() => response.json());
        assert.deepStrictEqual(body, { status: "ok" });
      }).pipe(Effect.scoped);
    }).pipe(Effect.retry({ times: 3 })),
  );
});
