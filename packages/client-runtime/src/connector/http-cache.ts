import { Context, Effect, Layer, Redacted } from "effect";
import {
  connectorTransportCacheKey,
  makeConnectorHttp,
  type ConnectorHttpOptions,
  type ConnectorHttpShape,
} from "./http.ts";

export interface SingleEntryCache<Options, Client> {
  readonly get: (options: Options) => Effect.Effect<Client>;
  readonly invalidate: () => Effect.Effect<void>;
}

const sameCacheKey = (
  left: readonly unknown[],
  right: readonly unknown[],
): boolean =>
  left.length === right.length &&
  left.every((value, index) => value === right[index]);

/**
 * Holds at most one cached client, keyed by the normalized request options.
 * A changed key replaces the previous cached client, and `invalidate` drops
 * it eagerly.
 */
export const makeSingleEntryCache = <Options, Client>(
  name: string,
  keyOf: (options: Options) => readonly unknown[],
  create: (options: Options) => Effect.Effect<Client>,
): Effect.Effect<SingleEntryCache<Options, Client>> =>
  Effect.sync(() => {
    let current:
      | {
          readonly key: readonly unknown[];
          readonly client: Effect.Effect<Client>;
        }
      | undefined;

    const get: SingleEntryCache<Options, Client>["get"] = Effect.fn(name)(
      function* (options: Options) {
        const key = keyOf(options);
        let entry = current;
        if (entry === undefined || !sameCacheKey(entry.key, key)) {
          const client = yield* Effect.cached(create(options));
          entry = { key, client };
          current = entry;
        }
        return yield* entry.client;
      },
    );

    const invalidate: SingleEntryCache<Options, Client>["invalidate"] =
      Effect.fn(`${name}.invalidate`)(() =>
        Effect.sync(() => {
          current = undefined;
        }),
      );

    return { get, invalidate };
  });

const connectorHttpCacheKey = (
  options: ConnectorHttpOptions,
): readonly unknown[] => [
  ...connectorTransportCacheKey(options),
  Redacted.value(options.token),
];

export interface ConnectorHttpCacheShape {
  readonly get: (
    options: ConnectorHttpOptions,
  ) => Effect.Effect<ConnectorHttpShape>;
  readonly invalidate: () => Effect.Effect<void>;
}

/**
 * Reuses the expensive generated `HttpApiClient` across requests and
 * validation retries for the active connector credentials. Holds at most one
 * client; a changed base URL, token, timeout, or fetch implementation replaces
 * the previous client, and `invalidate` drops it on disconnect or credential
 * clear.
 */
export class ConnectorHttpCache extends Context.Service<
  ConnectorHttpCache,
  ConnectorHttpCacheShape
>()("opencode-bazook/client-runtime/ConnectorHttpCache") {}

export const layerConnectorHttpCache: Layer.Layer<ConnectorHttpCache> =
  Layer.effect(
    ConnectorHttpCache,
    makeSingleEntryCache(
      "ConnectorHttpCache.get",
      connectorHttpCacheKey,
      makeConnectorHttp,
    ),
  );
