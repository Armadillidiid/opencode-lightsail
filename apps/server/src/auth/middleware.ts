import { Effect, Layer } from "effect";
import {
  ConnectorAuth,
  ConnectorPrincipal,
  ConnectorUnauthorized,
} from "@opencode-bazook/contracts";
import { ConnectorToken } from "./token.ts";

export const unauthorizedMessage = "Missing or invalid bearer token";

export const ConnectorAuthLive = Layer.effect(
  ConnectorAuth,
  Effect.gen(function* () {
    const tokens = yield* ConnectorToken;

    return ConnectorAuth.of({
      bearer: (httpEffect, { credential }) => {
        if (!tokens.verify(credential)) {
          return Effect.fail(
            new ConnectorUnauthorized({ message: unauthorizedMessage }),
          );
        }

        return Effect.provideService(httpEffect, ConnectorPrincipal, {
          scope: "local-browser",
        });
      },
    });
  }),
);
