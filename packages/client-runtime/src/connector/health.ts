import { SystemApi, type Health } from "@opencode-bazook/contracts";
import { Context, Duration, Effect, Layer } from "effect";
import { HttpApiClient } from "effect/http-api";
import type { ConnectorClientError } from "./failure.ts";
import { connectorTransportCacheKey, makeConnectorClient } from "./http.ts";
import { makeSingleEntryCache } from "./http-cache.ts";

export interface ConnectorHealthOptions {
  readonly baseUrl: string | URL;
  readonly timeout?: Duration.Input;
  readonly fetch?: typeof globalThis.fetch;
}

export interface ConnectorHealthShape {
  readonly probe: (
    options: ConnectorHealthOptions,
  ) => Effect.Effect<Health, ConnectorClientError>;
}

export class ConnectorHealth extends Context.Service<
  ConnectorHealth,
  ConnectorHealthShape
>()("opencode-bazook/client-runtime/ConnectorHealth") {}

interface ConnectorHealthProbe {
  readonly probe: () => Effect.Effect<Health, ConnectorClientError>;
}

const makeConnectorHealthProbe = (
  options: ConnectorHealthOptions,
): Effect.Effect<ConnectorHealthProbe> =>
  // The public health endpoint is in the system group, which has no client
  // middleware. Building from that group keeps the probe free of credentials
  // and Authorization headers.
  makeConnectorClient(
    options,
    Layer.empty,
    (baseUrl) => HttpApiClient.fromGroup(SystemApi, { baseUrl }),
    (client, run) => {
      const probe: ConnectorHealthProbe["probe"] = Effect.fn(
        "ConnectorHealth.probe",
      )(() => run(client.health()));

      return { probe };
    },
  );

export const layerConnectorHealth: Layer.Layer<ConnectorHealth> = Layer.effect(
  ConnectorHealth,
  Effect.gen(function* () {
    const cache = yield* makeSingleEntryCache(
      "ConnectorHealth.getProbe",
      connectorTransportCacheKey,
      makeConnectorHealthProbe,
    );

    const probe: ConnectorHealthShape["probe"] = Effect.fn(
      "ConnectorHealth.probe",
    )(function* (options: ConnectorHealthOptions) {
      const client = yield* cache.get(options);
      return yield* client.probe();
    });

    return { probe };
  }),
);
