import { Config, ConfigProvider, Context, Effect, Layer } from "effect";

/** Loopback address the Local connector binds to. Never bind to a non-loopback interface. */
export const Host = "127.0.0.1";

/** Default Local connector port when PORT is unset. */
export const DefaultPort = 48456;

/** Environment variable naming the hosted web origin (also used for the CLI connect URL). */
export const WebOriginEnvName = "CONNECTOR_WEB_ORIGIN";

/** Default hosted web origin for local development when CONNECTOR_WEB_ORIGIN is unset. */
export const DefaultWebOrigin = "http://localhost:3000";

/**
 * Explicit local development web origins. These are fixed, not inferred from
 * arbitrary localhost ports.
 */
export const DevWebOrigins: ReadonlyArray<string> = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
];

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

/**
 * Validate and normalize an exact absolute http(s) origin.
 * Rejects credentials, paths, query strings, fragments, and wildcards.
 */
export const normalizeOrigin = (value: string): string | undefined => {
  if (value.length === 0 || value !== value.trim() || value.includes("*")) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return undefined;
  }
  if (url.username !== "" || url.password !== "") {
    return undefined;
  }
  if (url.search !== "" || url.hash !== "") {
    return undefined;
  }
  if (url.pathname !== "/") {
    return undefined;
  }
  if (url.origin.includes("*")) {
    return undefined;
  }
  return url.origin;
};

export const WebOriginConfig: Config.Config<string> = Config.String(
  WebOriginEnvName,
).pipe(
  Config.withDefault(DefaultWebOrigin),
  Config.mapEffect((value) => {
    const origin = normalizeOrigin(value);
    if (origin === undefined) {
      return Effect.fail(
        new Config.ConfigError(
          new ConfigProvider.SourceError({
            message:
              WebOriginEnvName +
              " must be an exact absolute http(s) origin without path, query, fragment, credentials, or wildcard",
          }),
        ),
      );
    }
    return Effect.succeed(origin);
  }),
);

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
    const webOrigin = yield* WebOriginConfig;
    const devOrigins = DevWebOrigins;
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
