import {
  ConnectorFragmentError,
  decodeConnectorFragment,
  type ConnectorCredentials,
  type ConnectorFragmentErrorReason,
  type InvalidConnectorCredentials,
} from "@opencode-bazook/contracts";
import { Context, Effect, Layer, Option, Result } from "effect";
import { readGlobal } from "./browser.ts";
import { ConnectorStorage } from "./storage.ts";

export type { ConnectorFragmentErrorReason };
export { ConnectorFragmentError };

export interface ConnectorLocationLike {
  readonly hash: string;
  readonly pathname: string;
  readonly search: string;
}

export interface ConnectorHistoryLike {
  readonly state?: unknown;
  readonly replaceState: (
    data: unknown,
    unused: string,
    url?: string | URL | null,
  ) => void;
}

const fragmentError = (
  reason: ConnectorFragmentErrorReason,
  message: string,
): ConnectorFragmentError =>
  new ConnectorFragmentError({
    reason,
    message,
  });

export const connectorUrlWithoutFragment = (
  location: Pick<ConnectorLocationLike, "pathname" | "search">,
): string => `${location.pathname}${location.search}`;

export const stripConnectorFragment = (
  history: ConnectorHistoryLike,
  location: ConnectorLocationLike,
): string => {
  const url = connectorUrlWithoutFragment(location);
  if (location.hash.length > 0) {
    history.replaceState(history.state, "", url);
  }
  return url;
};

export const parseConnectorFragment = decodeConnectorFragment;

const isLocationLike = (value: unknown): value is ConnectorLocationLike => {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  if (!("hash" in value) || !("pathname" in value) || !("search" in value)) {
    return false;
  }
  return (
    typeof value.hash === "string" &&
    typeof value.pathname === "string" &&
    typeof value.search === "string"
  );
};

const isHistoryLike = (value: unknown): value is ConnectorHistoryLike => {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  if (!("replaceState" in value)) {
    return false;
  }
  return typeof value.replaceState === "function";
};

export interface TakeConnectorFragmentOptions {
  readonly location?: ConnectorLocationLike;
  readonly history?: ConnectorHistoryLike;
}

export const takeConnectorFragment = (
  options?: TakeConnectorFragmentOptions,
): Result.Result<ConnectorCredentials, ConnectorFragmentError> => {
  const rawLocation = options?.location ?? readGlobal("location");
  if (!isLocationLike(rawLocation)) {
    return Result.fail(
      fragmentError("missing-fragment", "Connector fragment is missing"),
    );
  }
  const location = rawLocation;
  const hash = location.hash;
  if (hash.length > 0) {
    const rawHistory = options?.history ?? readGlobal("history");
    if (!isHistoryLike(rawHistory)) {
      return Result.fail(
        fragmentError(
          "malformed-fragment",
          "Connector fragment could not be cleared",
        ),
      );
    }
    stripConnectorFragment(rawHistory, location);
  }
  return parseConnectorFragment(hash);
};

export interface ConnectorConnectionShape {
  readonly load: () => Effect.Effect<Option.Option<ConnectorCredentials>>;
  readonly save: (
    credentials: ConnectorCredentials,
  ) => Effect.Effect<void, InvalidConnectorCredentials>;
  readonly clear: () => Effect.Effect<void>;
  readonly ingestFragment: (
    options?: TakeConnectorFragmentOptions,
  ) => Effect.Effect<ConnectorCredentials, ConnectorFragmentError>;
}

export class ConnectorConnection extends Context.Service<
  ConnectorConnection,
  ConnectorConnectionShape
>()("opencode-bazook/client-runtime/ConnectorConnection") {}

export const layerConnectorConnection = Layer.effect(
  ConnectorConnection,
  Effect.gen(function* () {
    const storage = yield* ConnectorStorage;

    const load: ConnectorConnectionShape["load"] = Effect.fn(
      "ConnectorConnection.load",
    )(() => Effect.sync(() => storage.load()));

    const save: ConnectorConnectionShape["save"] = Effect.fn(
      "ConnectorConnection.save",
    )(function* (credentials: ConnectorCredentials) {
      const result = storage.save(credentials);
      if (Result.isFailure(result)) {
        return yield* Effect.fail(result.failure);
      }
    });

    const clear: ConnectorConnectionShape["clear"] = Effect.fn(
      "ConnectorConnection.clear",
    )(() =>
      Effect.sync(() => {
        storage.clear();
      }),
    );

    const ingestFragment: ConnectorConnectionShape["ingestFragment"] =
      Effect.fn("ConnectorConnection.ingestFragment")(function* (
        options?: TakeConnectorFragmentOptions,
      ) {
        const parsed = takeConnectorFragment(options);
        if (Result.isFailure(parsed)) {
          return yield* Effect.fail(parsed.failure);
        }
        // The fragment decoder and storage save share the same schema; a
        // save failure here is an invariant violation, not a user error.
        yield* Effect.orDie(save(parsed.success));
        return parsed.success;
      });

    return { load, save, clear, ingestFragment };
  }),
);
