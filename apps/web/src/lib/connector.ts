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
  type ConnectorKeyValueStorage,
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

export type RevalidateConnectorArg = ConnectorConnectedSnapshot | null;

export interface ConnectorAtomsOptions {
  readonly sessionStorage?: ConnectorKeyValueStorage | null;
  readonly fetch?: typeof globalThis.fetch;
}

export const createConnectorAtoms = (options: ConnectorAtomsOptions = {}) => {
  const sessionStorage =
    options.sessionStorage === undefined
      ? browserSessionStorage()
      : options.sessionStorage;
  const storageLayer = layerConnectorStorage(sessionStorage);
  const connectorLayer = layerConnectorConnection.pipe(
    Layer.provideMerge(storageLayer),
  );

  /**
   * One connector runtime per browser page, backed by the client-runtime layers.
   * The connection service owns the token in memory and per-tab sessionStorage.
   */
  const runtime = Atom.keepAlive(Atom.runtime(connectorLayer));

  const stateAtom = Atom.make<ConnectorState>({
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
          fetch: options.fetch,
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
    get.set(stateAtom, { status: "initializing" });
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
      get.set(stateAtom, next);
      return next;
    }

    get.set(stateAtom, {
      status: "connecting",
      port: credentials.port,
    });
    const next = yield* validateCredentials(credentials);
    get.set(stateAtom, next);
    return next;
  });

  /**
   * Keep-alive atom effect: mounting it reads/validates once per page and its
   * cached AsyncResult prevents Strict Mode or remounts from consuming the
   * fragment twice.
   */
  const initializeAtom = runtime
    .atom(initializeConnector)
    .pipe(Atom.keepAlive, Atom.withLabel("web:connector:initialize"));

  const revalidateConnector = Effect.fn("revalidateConnector")(function* (
    previous: RevalidateConnectorArg,
    get: Atom.FnContext,
  ) {
    const connection = yield* ConnectorConnection;
    const stored = yield* connection.load();
    if (Option.isNone(stored)) {
      get.set(stateAtom, { status: "disconnected" });
      return;
    }
    const credentials = stored.value;
    const snapshot = previous ?? undefined;
    get.set(stateAtom, {
      status: "connecting",
      port: credentials.port,
      ...(snapshot === undefined ? {} : { previous: snapshot }),
    });
    const next = yield* validateCredentials(credentials, snapshot);
    get.set(stateAtom, next);
  });

  const revalidateAtom =
    runtime.fn<RevalidateConnectorArg>()(revalidateConnector);

  const disconnectConnector = Effect.fn("disconnectConnector")(function* (
    _arg: void,
    get: Atom.FnContext,
  ) {
    const connection = yield* ConnectorConnection;
    yield* connection.clear();
    get.set(stateAtom, { status: "disconnected" });
  });

  const disconnectAtom = runtime.fn<void>()(disconnectConnector);

  return {
    runtime,
    stateAtom,
    initializeAtom,
    revalidateAtom,
    disconnectAtom,
  };
};

const defaultAtoms = createConnectorAtoms();

export const connectorRuntime = defaultAtoms.runtime;
export const connectorStateAtom = defaultAtoms.stateAtom;
export const initializeConnectorAtom = defaultAtoms.initializeAtom;
export const revalidateConnectorAtom = defaultAtoms.revalidateAtom;
export const disconnectConnectorAtom = defaultAtoms.disconnectAtom;
