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
} from "#/features/connector/model.ts";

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

const requestDescriptor = (
  credentials: ConnectorCredentials,
): Effect.Effect<ConnectorDescriptor, ConnectorClientError> =>
  Effect.gen(function* () {
    const http = yield* ConnectorHttp;
    return yield* http.describe();
  }).pipe(
    Effect.provide(
      layerConnectorHttp({
        baseUrl: connectorBaseUrl(credentials.port),
        token: credentials.token,
      }),
    ),
  );

const validateCredentials = (
  credentials: ConnectorCredentials,
  previous?: ConnectorConnectedSnapshot,
): Effect.Effect<ConnectorState, never, ConnectorConnection> =>
  Effect.gen(function* () {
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
      yield* connection.disconnect();
    }
    return outcome.state;
  });

const initializeConnector = (
  get: Atom.AtomContext,
): Effect.Effect<ConnectorState, never, ConnectorConnection> =>
  Effect.gen(function* () {
    get.set(connectorStateAtom, { status: "initializing" });
    const connection = yield* ConnectorConnection;
    const fragment = yield* Effect.result(connection.connectFromFragment());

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

export type RetryConnectorArg = ConnectorConnectedSnapshot | null;

export const retryConnectorAtom = connectorRuntime.fn<RetryConnectorArg>()(
  (previous, get) =>
    Effect.gen(function* () {
      const connection = yield* ConnectorConnection;
      const state = yield* connection.getState();
      if (state.status !== "connected") {
        get.set(connectorStateAtom, { status: "disconnected" });
        return;
      }
      const snapshot = previous ?? undefined;
      get.set(connectorStateAtom, {
        status: "connecting",
        port: state.port,
        ...(snapshot === undefined ? {} : { previous: snapshot }),
      });
      const next = yield* validateCredentials(
        { token: state.token, port: state.port },
        snapshot,
      );
      get.set(connectorStateAtom, next);
    }),
);

export const checkConnectorAtom =
  connectorRuntime.fn<ConnectorConnectedSnapshot>()((snapshot, get) =>
    Effect.gen(function* () {
      const connection = yield* ConnectorConnection;
      const state = yield* connection.getState();
      if (state.status !== "connected") {
        get.set(connectorStateAtom, { status: "disconnected" });
        return;
      }
      get.set(connectorStateAtom, {
        status: "connecting",
        port: state.port,
        previous: snapshot,
      });
      const next = yield* validateCredentials(
        { token: state.token, port: state.port },
        snapshot,
      );
      get.set(connectorStateAtom, next);
    }),
  );

export const disconnectConnectorAtom = connectorRuntime.fn<void>()(
  (_arg, get) =>
    Effect.gen(function* () {
      const connection = yield* ConnectorConnection;
      yield* connection.disconnect();
      get.set(connectorStateAtom, { status: "disconnected" });
    }),
);
