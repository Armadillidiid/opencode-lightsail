import {
  Context,
  Effect,
  Result,
  Layer,
  Option,
  Redacted,
  Ref,
  Schema,
} from "effect";
import { readGlobal } from "./browser.ts";
import {
  connectorBaseUrl,
  isValidConnectorPort,
  isValidConnectorToken,
  type ConnectorConnectionState,
  type ConnectorCredentials,
} from "./credentials.ts";
import { ConnectorStorage } from "./storage.ts";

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

export type ConnectorFragmentErrorReason =
  | "missing-fragment"
  | "malformed-fragment"
  | "invalid-token"
  | "invalid-port";

export class ConnectorFragmentError extends Schema.TaggedError<ConnectorFragmentError>()(
  "ConnectorFragmentError",
  {
    reason: Schema.Literals([
      "missing-fragment",
      "malformed-fragment",
      "invalid-token",
      "invalid-port",
    ]),
    message: Schema.String,
  },
) {}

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

const decodeFragmentValue = (value: string): string | undefined => {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
};

export const parseConnectorFragment = (
  hash: string,
): Result.Result<ConnectorCredentials, ConnectorFragmentError> => {
  if (!hash.startsWith("#")) {
    return Result.fail(
      fragmentError("missing-fragment", "Connector fragment is missing"),
    );
  }
  const raw = hash.slice(1);
  if (raw.length === 0) {
    return Result.fail(
      fragmentError("missing-fragment", "Connector fragment is missing"),
    );
  }

  const segments = raw.split("&");
  if (segments.length > 2) {
    return Result.fail(
      fragmentError("malformed-fragment", "Connector fragment is malformed"),
    );
  }

  let tokenValue: string | undefined;
  let portValue: string | undefined;
  const seen = new Set<string>();

  for (const segment of segments) {
    const separator = segment.indexOf("=");
    if (separator <= 0) {
      return Result.fail(
        fragmentError("malformed-fragment", "Connector fragment is malformed"),
      );
    }
    const key = segment.slice(0, separator);
    if (key !== "token" && key !== "port") {
      return Result.fail(
        fragmentError("malformed-fragment", "Connector fragment is malformed"),
      );
    }
    if (seen.has(key)) {
      return Result.fail(
        fragmentError("malformed-fragment", "Connector fragment is malformed"),
      );
    }
    seen.add(key);

    const decoded = decodeFragmentValue(segment.slice(separator + 1));
    if (decoded === undefined) {
      return Result.fail(
        fragmentError("malformed-fragment", "Connector fragment is malformed"),
      );
    }
    if (key === "token") {
      tokenValue = decoded;
    } else {
      portValue = decoded;
    }
  }

  if (tokenValue === undefined || portValue === undefined) {
    return Result.fail(
      fragmentError("malformed-fragment", "Connector fragment is malformed"),
    );
  }
  if (!isValidConnectorToken(tokenValue)) {
    return Result.fail(
      fragmentError("invalid-token", "Connector fragment token is invalid"),
    );
  }
  if (!/^[1-9][0-9]{0,4}$/.test(portValue)) {
    return Result.fail(
      fragmentError("invalid-port", "Connector fragment port is invalid"),
    );
  }
  const port = Number(portValue);
  if (!isValidConnectorPort(port)) {
    return Result.fail(
      fragmentError("invalid-port", "Connector fragment port is invalid"),
    );
  }

  return Result.succeed({ token: Redacted.make(tokenValue), port });
};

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
  readonly getState: () => Effect.Effect<ConnectorConnectionState>;
  readonly load: () => Effect.Effect<Option.Option<ConnectorCredentials>>;
  readonly connect: (
    credentials: ConnectorCredentials,
  ) => Effect.Effect<ConnectorCredentials>;
  readonly connectFromFragment: (
    options?: TakeConnectorFragmentOptions,
  ) => Effect.Effect<ConnectorCredentials, ConnectorFragmentError>;
  readonly disconnect: () => Effect.Effect<void>;
}

export class ConnectorConnection extends Context.Service<
  ConnectorConnection,
  ConnectorConnectionShape
>()("opencode-bazook/client-runtime/ConnectorConnection") {}

const connectedState = (
  credentials: ConnectorCredentials,
): ConnectorConnectionState => ({
  status: "connected",
  port: credentials.port,
  baseUrl: connectorBaseUrl(credentials.port),
  token: credentials.token,
});

export const layerConnectorConnection = Layer.effect(
  ConnectorConnection,
  Effect.gen(function* () {
    const storage = yield* ConnectorStorage;
    const stateRef = yield* Ref.make<ConnectorConnectionState>({
      status: "disconnected",
    });

    const connect = (credentials: ConnectorCredentials) =>
      Effect.gen(function* () {
        storage.save(credentials);
        yield* Ref.set(stateRef, connectedState(credentials));
        return credentials;
      });

    return {
      getState: () => Ref.get(stateRef),
      load: () =>
        Effect.gen(function* () {
          const stored = storage.load();
          if (Option.isSome(stored)) {
            yield* Ref.set(stateRef, connectedState(stored.value));
          }
          return stored;
        }),
      connect,
      connectFromFragment: (options) =>
        Effect.gen(function* () {
          const parsed = takeConnectorFragment(options);
          if (Result.isFailure(parsed)) {
            return yield* Effect.fail(parsed.failure);
          }
          return yield* connect(parsed.success);
        }),
      disconnect: () =>
        Effect.gen(function* () {
          storage.clear();
          yield* Ref.set(stateRef, { status: "disconnected" });
        }),
    };
  }),
);
