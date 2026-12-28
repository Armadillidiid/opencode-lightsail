import {
  ConnectorConnection,
  ConnectorHttp,
  browserSessionStorage,
  connectorBaseUrl,
  layerConnectorConnection,
  layerConnectorHttp,
  layerConnectorStorage,
  type ConnectorClientError,
  type ConnectorCredentials,
} from "@opencode-bazook/client-runtime";
import { Effect, Layer, Option, Result } from "effect";
import { Atom } from "effect/reactivity";
import {
  describeConnectorFailure,
  fragmentErrorNotice,
  type ConnectorConnectedSnapshot,
  type ConnectorDescriptor,
  type ConnectorState,
  type DisconnectedNotice,
} from "#/lib/connector-state.ts";

const storageLayer = layerConnectorStorage(browserSessionStorage());
const connectorLayer = layerConnectorConnection.pipe(
  Layer.provideMerge(storageLayer),
);

/**
 * One connector runtime per browser page, backed by the client-runtime layers.
 * The connection service owns the token in memory and per-tab sessionStorage.
 */
export const connectorRuntime = Atom.keepAlive(Atom.runtime(connectorLayer));

export const connectorStateAtom = Atom.make<ConnectorState>({
  status: "initializing",
}).pipe(Atom.keepAlive, Atom.withLabel("web:connector:state"));

const requestDescriptor = Effect.fn("requestDescriptor")(function* (
  credentials: ConnectorCredentials,
): Effect.fn.Return<ConnectorDescriptor, ConnectorClientError> {
  const http = yield* ConnectorHttp.pipe(
    Effect.provide(
      layerConnectorHttp({
        baseUrl: connectorBaseUrl(credentials.port),
        token: credentials.token,
      }),
    ),
  );
  return yield* http.describe();
});

const validateCredentials = Effect.fn("validateCredentials")(function* (
  credentials: ConnectorCredentials,
  previous?: ConnectorConnectedSnapshot,
): Effect.fn.Return<ConnectorState, never, ConnectorConnection> {
  const connection = yield* ConnectorConnection;
  const result = yield* Effect.result(requestDescriptor(credentials));
  if (Result.isSuccess(result)) {
    return {
      status: "connected",
      port: credentials.port,
      descriptor: result.success,
    } satisfies ConnectorState;
  }
  const outcome = describeConnectorFailure(
    result.failure,
    credentials.port,
    previous,
  );
  if (outcome.clearCredentials) {
    yield* connection.clear();
  }
  return outcome.state;
});

const initializeConnector = Effect.fn("initializeConnector")(function* (
  get: Atom.AtomContext,
): Effect.fn.Return<ConnectorState, never, ConnectorConnection> {
  get.set(connectorStateAtom, { status: "initializing" });
  const connection = yield* ConnectorConnection;
  const fragment = yield* Effect.result(connection.ingestFragment());

  let credentials: ConnectorCredentials | undefined;
  let notice: DisconnectedNotice | undefined;
  if (Result.isSuccess(fragment)) {
    credentials = fragment.success;
  } else if (fragment.failure.reason === "missing-fragment") {
    const stored = yield* connection.load();
    if (Option.isSome(stored)) {
      credentials = stored.value;
    }
  } else {
    notice = fragmentErrorNotice(fragment.failure.reason);
  }

  if (credentials === undefined) {
    const next: ConnectorState =
      notice === undefined
        ? { status: "disconnected" }
        : { status: "disconnected", notice };
    get.set(connectorStateAtom, next);
    return next;
  }

  get.set(connectorStateAtom, {
    status: "connecting",
    port: credentials.port,
  });
  const next = yield* validateCredentials(credentials);
  get.set(connectorStateAtom, next);
  return next;
});

/**
 * Keep-alive atom effect: mounting it reads/validates once per page and its
 * cached AsyncResult prevents Strict Mode or remounts from consuming the
 * fragment twice.
 */
export const initializeConnectorAtom = connectorRuntime
  .atom(initializeConnector)
  .pipe(Atom.keepAlive, Atom.withLabel("web:connector:initialize"));

export type RevalidateConnectorArg = ConnectorConnectedSnapshot | null;

const revalidateConnector = Effect.fn("revalidateConnector")(function* (
  previous: RevalidateConnectorArg,
  get: Atom.FnContext,
) {
  const connection = yield* ConnectorConnection;
  const stored = yield* connection.load();
  if (Option.isNone(stored)) {
    get.set(connectorStateAtom, { status: "disconnected" });
    return;
  }
  const credentials = stored.value;
  const snapshot = previous ?? undefined;
  get.set(connectorStateAtom, {
    status: "connecting",
    port: credentials.port,
    ...(snapshot === undefined ? {} : { previous: snapshot }),
  });
  const next = yield* validateCredentials(credentials, snapshot);
  get.set(connectorStateAtom, next);
});

export const revalidateConnectorAtom =
  connectorRuntime.fn<RevalidateConnectorArg>()(revalidateConnector);

const disconnectConnector = Effect.fn("disconnectConnector")(function* (
  _arg: void,
  get: Atom.FnContext,
) {
  const connection = yield* ConnectorConnection;
  yield* connection.clear();
  get.set(connectorStateAtom, { status: "disconnected" });
});

export const disconnectConnectorAtom =
  connectorRuntime.fn<void>()(disconnectConnector);
