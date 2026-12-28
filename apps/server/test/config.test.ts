import { assert, describe, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import {
  ConnectorConfig,
  ConnectorConfigLive,
  DefaultPort,
  DefaultWebOrigin,
  normalizeOrigin,
  WebOriginConfig,
  WebOriginEnvName,
} from "../src/config.ts";
import { ServerLive } from "../src/server.ts";

const parseWebOrigin = (env: Record<string, string>) =>
  WebOriginConfig.parse(
    ConfigProvider.fromEnv({ env, preserveEmptyStrings: true }),
  );

const loadConfig = (env: Record<string, string>) =>
  Effect.gen(function* () {
    return yield* ConnectorConfig;
  }).pipe(
    Effect.provide(ConnectorConfigLive),
    Effect.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({ env, preserveEmptyStrings: true }),
      ),
    ),
  );

describe("Connector config", () => {
  it.effect("normalizes exact absolute http(s) origins", () =>
    Effect.sync(() => {
      assert.strictEqual(
        normalizeOrigin("https://app.example.com"),
        "https://app.example.com",
      );
      assert.strictEqual(
        normalizeOrigin("https://App.Example.com/"),
        "https://app.example.com",
      );
      assert.strictEqual(
        normalizeOrigin("http://localhost:3000"),
        "http://localhost:3000",
      );
      assert.strictEqual(
        normalizeOrigin("http://127.0.0.1:3000"),
        "http://127.0.0.1:3000",
      );
      assert.strictEqual(
        normalizeOrigin("http://[::1]:3000"),
        "http://[::1]:3000",
      );
    }),
  );

  it.effect.each([
    "",
    " ",
    "not a url",
    "ftp://app.example.com",
    "http://localhost:3000/path",
    "http://localhost:3000?query=1",
    "http://localhost:3000#fragment",
    "http://user@localhost:3000",
    "*",
    "https://*.example.com",
    " http://localhost:3000",
    "http://localhost:3000 ",
  ])("rejects invalid origin %j", (value) =>
    Effect.sync(() => {
      assert.isUndefined(normalizeOrigin(value));
    }),
  );

  it.effect("defaults the hosted web origin to the local dev origin", () =>
    Effect.gen(function* () {
      const origin = yield* parseWebOrigin({});

      assert.strictEqual(origin, DefaultWebOrigin);
    }),
  );

  it.effect("accepts and normalizes a configured hosted web origin", () =>
    Effect.gen(function* () {
      const origin = yield* parseWebOrigin({
        [WebOriginEnvName]: "https://App.Example.com/",
      });

      assert.strictEqual(origin, "https://app.example.com");
    }),
  );

  it.effect.each(["", "not-a-url", "https://app.example.com/path", "*"])(
    "rejects invalid CONNECTOR_WEB_ORIGIN %j",
    (value) =>
      Effect.gen(function* () {
        const error = yield* parseWebOrigin({
          [WebOriginEnvName]: value,
        }).pipe(Effect.flip);

        assert.strictEqual(error._tag, "ConfigError");
        assert.include(error.message, WebOriginEnvName);
      }),
  );

  it.effect("combines configured hosted origin with explicit dev origins", () =>
    Effect.gen(function* () {
      const config = yield* loadConfig({
        PORT: "51000",
        [WebOriginEnvName]: "https://app.example.com/",
      });

      assert.strictEqual(config.host, "127.0.0.1");
      assert.strictEqual(config.port, 51000);
      assert.strictEqual(config.webOrigin, "https://app.example.com");
      assert.deepStrictEqual(config.allowedOrigins, [
        "https://app.example.com",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
      ]);
    }),
  );

  it.effect("deduplicates default local dev origin in the allowlist", () =>
    Effect.gen(function* () {
      const config = yield* loadConfig({});

      assert.strictEqual(config.port, DefaultPort);
      assert.deepStrictEqual(config.allowedOrigins, [
        DefaultWebOrigin,
        "http://127.0.0.1:3000",
      ]);
    }),
  );

  it.effect("fails server startup for an invalid CONNECTOR_WEB_ORIGIN", () =>
    Effect.gen(function* () {
      const error = yield* Layer.build(ServerLive).pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: { [WebOriginEnvName]: "https://app.example.com/path" },
              preserveEmptyStrings: true,
            }),
          ),
        ),
        Effect.scoped,
        Effect.flip,
      );

      assert.strictEqual(error._tag, "ConfigError");
      assert.include(error.message, WebOriginEnvName);
    }),
  );
});
