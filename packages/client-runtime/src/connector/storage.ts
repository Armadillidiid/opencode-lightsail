import { Context, Layer, Option, Redacted, Schema } from "effect";
import { readGlobal } from "./browser.ts";
import {
  isValidConnectorPort,
  isValidConnectorToken,
  type ConnectorCredentials,
} from "./credentials.ts";

export const ConnectorStorageKey = "opencode-bazook.connector.connection";

export interface ConnectorKeyValueStorage {
  readonly getItem: (key: string) => string | null;
  readonly setItem: (key: string, value: string) => void;
  readonly removeItem: (key: string) => void;
}

const StoredConnection = Schema.Struct({
  token: Schema.String,
  port: Schema.Number,
});

export interface ConnectorStorageShape {
  readonly load: () => Option.Option<ConnectorCredentials>;
  readonly save: (credentials: ConnectorCredentials) => void;
  readonly clear: () => void;
}

export class ConnectorStorage extends Context.Service<
  ConnectorStorage,
  ConnectorStorageShape
>()("opencode-bazook/client-runtime/ConnectorStorage") {}

const isKeyValueStorage = (
  value: unknown,
): value is ConnectorKeyValueStorage => {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  if (
    !("getItem" in value) ||
    !("setItem" in value) ||
    !("removeItem" in value)
  ) {
    return false;
  }
  return (
    typeof value.getItem === "function" &&
    typeof value.setItem === "function" &&
    typeof value.removeItem === "function"
  );
};

export const browserSessionStorage = ():
  | ConnectorKeyValueStorage
  | undefined => {
  const storage = readGlobal("sessionStorage");
  return isKeyValueStorage(storage) ? storage : undefined;
};

const decodeStoredConnection = (
  raw: string,
): ConnectorCredentials | undefined => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const decoded = Schema.decodeUnknownOption(StoredConnection)(parsed);
  if (Option.isNone(decoded)) {
    return undefined;
  }
  const { token, port } = decoded.value;
  if (!isValidConnectorToken(token) || !isValidConnectorPort(port)) {
    return undefined;
  }
  return { token: Redacted.make(token), port };
};

export const makeConnectorStorage = (
  sessionStorage?: ConnectorKeyValueStorage | null,
): ConnectorStorageShape => {
  let memory = Option.none<ConnectorCredentials>();
  const storage = sessionStorage ?? undefined;

  const clearStorage = (): void => {
    if (storage === undefined) {
      return;
    }
    try {
      storage.removeItem(ConnectorStorageKey);
    } catch {
      // Storage may be unavailable or blocked; memory is still cleared.
    }
  };

  return {
    load: () => {
      if (Option.isSome(memory)) {
        return memory;
      }
      if (storage === undefined) {
        return Option.none();
      }
      let raw: string | null;
      try {
        raw = storage.getItem(ConnectorStorageKey);
      } catch {
        return Option.none();
      }
      if (raw === null) {
        return Option.none();
      }
      const decoded = decodeStoredConnection(raw);
      if (decoded === undefined) {
        clearStorage();
        return Option.none();
      }
      memory = Option.some(decoded);
      return memory;
    },
    save: (credentials) => {
      if (
        !isValidConnectorPort(credentials.port) ||
        !isValidConnectorToken(Redacted.value(credentials.token))
      ) {
        return;
      }
      memory = Option.some(credentials);
      if (storage === undefined) {
        return;
      }
      try {
        storage.setItem(
          ConnectorStorageKey,
          JSON.stringify({
            token: Redacted.value(credentials.token),
            port: credentials.port,
          }),
        );
      } catch {
        // Quota or blocked storage; keep the in-memory connection.
      }
    },
    clear: () => {
      memory = Option.none();
      clearStorage();
    },
  };
};

export const layerConnectorStorage = (
  sessionStorage?: ConnectorKeyValueStorage | null,
): Layer.Layer<ConnectorStorage> =>
  Layer.succeed(ConnectorStorage, makeConnectorStorage(sessionStorage));
