import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { Config, ConfigProvider, Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { createServer } from "node:http";
import { Api } from "./api.ts";

export const Host = "127.0.0.1";
export const DefaultPort = 48456;
export const PortConfig = Config.Port("PORT").pipe(
  Config.withDefault(DefaultPort),
);

export const SystemLive = HttpApiBuilder.group(Api, "system", (handlers) =>
  handlers.handleAll({
    health: () => Effect.succeed({ status: "ok" as const }),
  }),
);

export const ApiLive = HttpApiBuilder.layer(Api).pipe(
  Layer.provide(SystemLive),
);

export const ServerLive = HttpRouter.serve(ApiLive).pipe(
  Layer.provide(
    NodeHttpServer.layerConfig(createServer, {
      host: Config.succeed(Host),
      port: PortConfig,
    }),
  ),
);

export const RuntimeConfigProvider = ConfigProvider.fromEnv({
  preserveEmptyStrings: true,
});

export const RuntimeLive = ServerLive.pipe(
  Layer.provide(ConfigProvider.layer(RuntimeConfigProvider)),
);

export const main = (): void => {
  Layer.launch(RuntimeLive).pipe(NodeRuntime.runMain);
};
