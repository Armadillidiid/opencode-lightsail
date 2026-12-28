import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  configProviderFromEnv,
  DefaultDevWebOrigins,
  DefaultPort,
  DefaultWebOrigin,
  DevOriginsEnvName,
  loadConnectorConfig,
  normalizeOrigin,
  WebOriginConfig,
  WebOriginEnvName,
} from "../src/config.ts";

const parseWebOrigin = (env: Record<string, string>) =>
  WebOriginConfig.parse(configProviderFromEnv(env));

const loadConfig = (env: Record<string, string>) => loadConnectorConfig(env);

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

  it.effect("defaults the hosted frontend origin to the local dev origin", () =>
    Effect.gen(function* () {
      const origin = yield* parseWebOrigin({});

      assert.strictEqual(origin, DefaultWebOrigin);
    }),
  );

  it.effect("accepts and normalizes a configured hosted frontend origin", () =>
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

  it.effect(
    "allows only the configured hosted origin when CONNECTOR_DEV_ORIGINS is unset",
    () =>
      Effect.gen(function* () {
        const config = yield* loadConfig({
          PORT: "51000",
          [WebOriginEnvName]: "https://app.example.com/",
        });

        assert.strictEqual(config.host, "127.0.0.1");
        assert.strictEqual(config.port, 51000);
        assert.strictEqual(config.webOrigin, "https://app.example.com");
        assert.deepStrictEqual(config.devOrigins, []);
        assert.deepStrictEqual(config.allowedOrigins, [
          "https://app.example.com",
        ]);
      }),
  );

  it.effect(
    "adds explicit normalized and deduplicated CONNECTOR_DEV_ORIGINS to the allowlist",
    () =>
      Effect.gen(function* () {
        const config = yield* loadConfig({
          [WebOriginEnvName]: "https://app.example.com",
          [DevOriginsEnvName]:
            " https://Dev.Example.com/ , http://localhost:5173,http://localhost:5173 ",
        });

        assert.deepStrictEqual(config.devOrigins, [
          "https://dev.example.com",
          "http://localhost:5173",
        ]);
        assert.deepStrictEqual(config.allowedOrigins, [
          "https://app.example.com",
          "https://dev.example.com",
          "http://localhost:5173",
        ]);
      }),
  );

  it.effect("defaults to the explicit local dev origins in development", () =>
    Effect.gen(function* () {
      const config = yield* loadConfig({});

      assert.strictEqual(config.port, DefaultPort);
      assert.deepStrictEqual(config.devOrigins, DefaultDevWebOrigins);
      assert.deepStrictEqual(config.allowedOrigins, [
        DefaultWebOrigin,
        "http://127.0.0.1:3000",
      ]);
    }),
  );

  it.effect(
    "disables dev origins with an explicit empty CONNECTOR_DEV_ORIGINS",
    () =>
      Effect.gen(function* () {
        const config = yield* loadConfig({ [DevOriginsEnvName]: "" });

        assert.deepStrictEqual(config.devOrigins, []);
        assert.deepStrictEqual(config.allowedOrigins, [DefaultWebOrigin]);
      }),
  );

  it.effect.each([
    " ",
    "not-a-url",
    "https://dev.example.com/path",
    "*",
    "https://dev.example.com,,http://localhost:5173",
  ])("rejects invalid CONNECTOR_DEV_ORIGINS %j", (value) =>
    Effect.gen(function* () {
      const error = yield* loadConfig({
        [DevOriginsEnvName]: value,
      }).pipe(Effect.flip);

      assert.strictEqual(error._tag, "ConfigError");
      assert.include(error.message, DevOriginsEnvName);
    }),
  );

  it.effect(
    "fails connector config loading for an invalid CONNECTOR_WEB_ORIGIN",
    () =>
      Effect.gen(function* () {
        const error = yield* loadConnectorConfig({
          [WebOriginEnvName]: "https://app.example.com/path",
        }).pipe(Effect.flip);

        assert.strictEqual(error._tag, "ConfigError");
        assert.include(error.message, WebOriginEnvName);
      }),
  );
});
