import { NodeHttpServer } from "@effect/platform-node";
import { Effect, Layer, Redacted } from "effect";
import { HttpRouter } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { createServer } from "node:http";
import {
  Api,
  ConnectorPrincipal,
  type ConnectorDescriptor,
} from "@opencode-bazook/contracts";
import { ConnectorVersion } from "./version.ts";
import { ConnectorAuthLive } from "./auth/middleware.ts";
import { ConnectorToken } from "./auth/token.ts";
import { ConnectorConfig, type ConnectorConfigService } from "./config.ts";
import { defectResponseLayer, schemaErrorLayer } from "./http/errors.ts";
import {
  HeaderRedactionLive,
  RedactedLoggerLive,
  UrlRedactionLive,
} from "./http/logging.ts";
import {
  makeConnectorSecurityLayer,
  makeConnectorSecurityPolicy,
} from "./http/security.ts";

export const ConnectorName = "opencode-bazook";
export { ConnectorVersion };

export const SystemLive = HttpApiBuilder.group(Api, "system", (handlers) =>
  handlers.handleAll({
    health: () => Effect.succeed({ status: "ok" as const }),
  }),
).pipe(Layer.provide(schemaErrorLayer));

export const ConnectorHandlers = HttpApiBuilder.group(
  Api,
  "connector",
  (handlers) =>
    handlers.handleAll({
      describe: Effect.fn("ConnectorHandlers.describe")(
        function* (): Effect.fn.Return<
          ConnectorDescriptor,
          never,
          ConnectorPrincipal
        > {
          yield* ConnectorPrincipal;
          return {
            name: ConnectorName,
            version: ConnectorVersion,
          };
        },
      ),
    }),
);

export const ConnectorApiLive = ConnectorHandlers.pipe(
  Layer.provide(schemaErrorLayer),
  Layer.provideMerge(ConnectorAuthLive),
);

export const ApiLive = HttpApiBuilder.layer(Api).pipe(
  Layer.provide([SystemLive, ConnectorApiLive]),
);

export const SecurityLive = Layer.unwrap(
  Effect.map(ConnectorConfig, (config) =>
    makeConnectorSecurityLayer(
      makeConnectorSecurityPolicy({
        host: config.host,
        port: config.port,
        allowedOrigins: config.allowedOrigins,
      }),
    ),
  ),
);

export const AppLive = Layer.mergeAll(
  ApiLive,
  SecurityLive,
  defectResponseLayer,
  UrlRedactionLive,
  HeaderRedactionLive,
  RedactedLoggerLive,
);

/** Serve the API on the already-resolved connector config. */
export const makeServerLiveForToken = (
  token: string | Redacted.Redacted<string>,
  config: ConnectorConfigService,
) =>
  HttpRouter.serve(AppLive).pipe(
    Layer.provide(ConnectorToken.layerOf(token)),
    Layer.provide(Layer.succeed(ConnectorConfig, config)),
    Layer.provide(
      NodeHttpServer.layer(createServer, {
        host: config.host,
        port: config.port,
      }),
    ),
  );
