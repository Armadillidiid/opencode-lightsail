import {
  ConnectorDevOriginsEnvName,
  ConnectorHost,
  DefaultConnectorPort,
  DefaultDevWebOrigins,
  DefaultWebOrigin,
  normalizeOrigin,
  parseOriginList,
} from "@opencode-bazook/contracts";
import {
  Config,
  ConfigProvider,
  Context,
  Effect,
  Layer,
  Option,
  Result,
} from "effect";

export { DefaultDevWebOrigins, DefaultWebOrigin, normalizeOrigin };

/** Loopback address the Local connector binds to. Never bind to a non-loopback interface. */
export const Host = ConnectorHost;

/** Default Local connector port when PORT is unset. */
export const DefaultPort = DefaultConnectorPort;

/** Environment variable naming the hosted frontend origin (also used for the CLI connect URL). */
export const WebOriginEnvName = "CONNECTOR_WEB_ORIGIN";

/** Environment variable naming explicit local development origins for the Origin allowlist. */
export const DevOriginsEnvName = ConnectorDevOriginsEnvName;

/** Normalize process.env for ConfigProvider.fromEnv while keeping empty strings. */
export const toEnvRecord = (env: NodeJS.ProcessEnv): Record<string, string> => {
  const record: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      record[key] = value;
    }
  }
  return record;
};

export const PortConfig = Config.Port("PORT").pipe(
  Config.withDefault(DefaultPort),
);

const invalidOriginMessage = (envName: string): string =>
  envName +
  " must be an exact absolute http(s) origin without path, query, fragment, credentials, or wildcard";

const resolveWebOrigin = (
  value: string,
): Effect.Effect<string, Config.ConfigError> => {
  const origin = normalizeOrigin(value);
  if (origin === undefined) {
    return Effect.fail(
      new Config.ConfigError(
        new ConfigProvider.SourceError({
          message: invalidOriginMessage(WebOriginEnvName),
        }),
      ),
    );
  }
  return Effect.succeed(origin);
};

export const WebOriginConfig: Config.Config<string> = Config.option(
  Config.String(WebOriginEnvName),
).pipe(
  Config.mapEffect((value) =>
    resolveWebOrigin(Option.getOrElse(value, () => DefaultWebOrigin)),
  ),
);

const resolveDevOrigins = (
  value: string,
): Effect.Effect<ReadonlyArray<string>, Config.ConfigError> => {
  const parsed = parseOriginList(value);
  if (Result.isFailure(parsed)) {
    return Effect.fail(
      new Config.ConfigError(
        new ConfigProvider.SourceError({
          message:
            DevOriginsEnvName +
            " must be a comma-separated list of exact absolute http(s) origins without path, query, fragment, credentials, or wildcard",
        }),
      ),
    );
  }
  return Effect.succeed(parsed.success);
};

export interface ConnectorConfigService {
  readonly host: string;
  readonly port: number;
  readonly webOrigin: string;
  readonly devOrigins: ReadonlyArray<string>;
  readonly allowedOrigins: ReadonlyArray<string>;
}

export class ConnectorConfig extends Context.Service<
  ConnectorConfig,
  ConnectorConfigService
>()("opencode-bazook/server/ConnectorConfig") {}

export const ConnectorConfigLive = Layer.effect(
  ConnectorConfig,
  Effect.gen(function* () {
    const port = yield* PortConfig;
    const maybeWebOrigin = yield* Config.option(
      Config.String(WebOriginEnvName),
    );
    const webOrigin = yield* resolveWebOrigin(
      Option.getOrElse(maybeWebOrigin, () => DefaultWebOrigin),
    );
    const explicitDevOrigins = yield* Config.option(
      Config.String(DevOriginsEnvName),
    );
    let devOrigins: ReadonlyArray<string>;
    if (Option.isSome(explicitDevOrigins)) {
      devOrigins = yield* resolveDevOrigins(explicitDevOrigins.value);
    } else if (Option.isSome(maybeWebOrigin)) {
      // An explicit hosted frontend origin no longer trusts dev defaults.
      devOrigins = [];
    } else {
      devOrigins = DefaultDevWebOrigins;
    }
    const allowedOrigins = [...new Set([webOrigin, ...devOrigins])];
    return {
      host: Host,
      port,
      webOrigin,
      devOrigins,
      allowedOrigins,
    };
  }),
);

/** Build a ConfigProvider from an explicit env object, preserving empty strings. */
export const configProviderFromEnv = (
  env: NodeJS.ProcessEnv,
): ReturnType<typeof ConfigProvider.fromEnv> =>
  ConfigProvider.fromEnv({
    env: toEnvRecord(env),
    preserveEmptyStrings: true,
  });

/**
 * Load and validate connector config once from an explicit environment.
 * The resolved service is the single config input for the CLI and server.
 */
export const loadConnectorConfig = Effect.fn("loadConnectorConfig")(function* (
  env: NodeJS.ProcessEnv,
) {
  return yield* ConnectorConfig.pipe(
    Effect.provide(ConnectorConfigLive),
    Effect.provide(ConfigProvider.layer(configProviderFromEnv(env))),
  );
});
