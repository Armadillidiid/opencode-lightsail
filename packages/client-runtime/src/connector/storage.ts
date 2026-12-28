import {
  ConnectorCredentialsSchema,
  InvalidConnectorCredentials,
  type ConnectorCredentials,
} from "@opencode-bazook/contracts";
import { Context, Layer, Option, Result, Redacted, Schema } from "effect";
import { readGlobal } from "./browser.ts";

export const ConnectorStorageKey = "opencode-bazook.connector.connection";

export interface ConnectorKeyValueStorage {
  readonly getItem: (key: string) => string | null;
  readonly setItem: (key: string, value: string) => void;
  readonly removeItem: (key: string) => void;
}

export interface ConnectorStorageShape {
  readonly load: () => Option.Option<ConnectorCredentials>;
  readonly save: (
    credentials: ConnectorCredentials,
  ) => Result.Result<void, InvalidConnectorCredentials>;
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
  return Option.getOrUndefined(
    Schema.decodeUnknownOption(ConnectorCredentialsSchema)(parsed),
  );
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
      const decoded = Schema.decodeUnknownResult(ConnectorCredentialsSchema)({
        token: Redacted.value(credentials.token),
        port: credentials.port,
      });
      if (Result.isFailure(decoded)) {
        return Result.fail(
          new InvalidConnectorCredentials({
            message: "Connector credentials are invalid",
          }),
        );
      }
      const valid = decoded.success;
      memory = Option.some(valid);
      if (storage !== undefined) {
        try {
          storage.setItem(
            ConnectorStorageKey,
            JSON.stringify(
              Schema.encodeSync(ConnectorCredentialsSchema)(valid),
            ),
          );
        } catch {
          // Quota or blocked storage; keep the in-memory connection.
        }
      }
      return Result.succeed(undefined);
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
