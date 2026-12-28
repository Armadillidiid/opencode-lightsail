import { Effect, Layer, Redacted } from "effect";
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
      bearer: Effect.fn("ConnectorAuth.bearer")(function* (
        httpEffect,
        { credential },
      ) {
        if (!tokens.verify(credential)) {
          const reason =
            Redacted.value(credential).length === 0
              ? "missing_credential"
              : "invalid_credential";
          return yield* Effect.fail(
            new ConnectorUnauthorized({ message: unauthorizedMessage, reason }),
          );
        }

        return yield* Effect.provideService(httpEffect, ConnectorPrincipal, {
          scope: "local-browser",
        });
      }),
    });
  }),
);
