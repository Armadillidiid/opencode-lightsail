import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { Config, ConfigProvider, Effect, Layer, Redacted } from "effect";
import { HttpRouter } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { createServer } from "node:http";
import {
  Api,
  ConnectorDescriptor,
  ConnectorPrincipal,
} from "@opencode-bazook/contracts";
import { ConnectorAuthLive } from "./auth/middleware.ts";
import { ConnectorToken } from "./auth/token.ts";
import {
  ConnectorConfig,
  ConnectorConfigLive,
  DefaultPort,
  Host,
  PortConfig,
  toEnvRecord,
} from "./config.ts";
import {
  makeConnectorSecurityLayer,
  makeConnectorSecurityPolicy,
} from "./http/security.ts";

export { DefaultPort, Host, PortConfig };
export const ConnectorName = "opencode-bazook";
export const ConnectorVersion = "0.1.0";

export const SystemLive = HttpApiBuilder.group(Api, "system", (handlers) =>
  handlers.handleAll({
    health: () => Effect.succeed({ status: "ok" as const }),
  }),
);

export const ConnectorHandlers = HttpApiBuilder.group(
  Api,
  "connector",
  (handlers) =>
    handlers.handleAll({
      describe: (): Effect.Effect<
        typeof ConnectorDescriptor.Type,
        never,
        ConnectorPrincipal
      > =>
        Effect.gen(function* () {
          yield* ConnectorPrincipal;
          return {
            name: ConnectorName,
            version: ConnectorVersion,
          };
        }),
    }),
);

export const ConnectorApiLive = ConnectorHandlers.pipe(
  Layer.provideMerge(ConnectorAuthLive),
);

export const ApiLive = HttpApiBuilder.layer(Api).pipe(
  Layer.provide([SystemLive, ConnectorApiLive]),
);

export const SecurityLive = Layer.unwrap(
  Effect.map(ConnectorConfig, (config) =>
    makeConnectorSecurityLayer(
      makeConnectorSecurityPolicy({
        port: config.port,
        allowedOrigins: config.allowedOrigins,
      }),
    ),
  ),
);

export const AppLive = Layer.mergeAll(ApiLive, SecurityLive);

const makeServerLiveWithToken = (tokenLayer: Layer.Layer<ConnectorToken>) =>
  HttpRouter.serve(AppLive).pipe(
    Layer.provide(tokenLayer),
    Layer.provide(ConnectorConfigLive),
    Layer.provide(
      NodeHttpServer.layerConfig(createServer, {
        host: Config.succeed(Host),
        port: PortConfig,
      }),
    ),
  );

export const ServerLive = makeServerLiveWithToken(ConnectorToken.layer);

export const ServerLiveForToken = (token: string | Redacted.Redacted<string>) =>
  makeServerLiveWithToken(ConnectorToken.layerOf(token));

export const RuntimeConfigProvider = ConfigProvider.fromEnv({
  preserveEmptyStrings: true,
});

export const RuntimeLive = ServerLive.pipe(
  Layer.provide(ConfigProvider.layer(RuntimeConfigProvider)),
);

export const makeServerRuntimeLive = (
  token: string | Redacted.Redacted<string>,
  env: NodeJS.ProcessEnv = process.env,
) =>
  ServerLiveForToken(token).pipe(
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({
          env: toEnvRecord(env),
          preserveEmptyStrings: true,
        }),
      ),
    ),
  );

export const main = (): void => {
  Layer.launch(RuntimeLive).pipe(NodeRuntime.runMain);
};
