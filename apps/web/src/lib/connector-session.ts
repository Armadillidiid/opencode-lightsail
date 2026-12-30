import { layerConnectorConnection } from "@opencode-bazook/client-runtime/connector/connection";
import type { ConnectorCredentials } from "@opencode-bazook/client-runtime/connector/credentials";
import { layerConnectorHealth } from "@opencode-bazook/client-runtime/connector/health";
import { layerConnectorHttpCache } from "@opencode-bazook/client-runtime/connector/http-cache";
import {
  ConnectorSession as RuntimeConnectorSession,
  layerConnectorSession,
  type ConnectorSessionSink,
  type RevalidateConnectorArg,
} from "@opencode-bazook/client-runtime/connector/session";
import type { ConnectorState } from "@opencode-bazook/client-runtime/connector/session-state";
import {
  browserSessionStorage,
  layerConnectorStorage,
  type ConnectorKeyValueStorage,
} from "@opencode-bazook/client-runtime/connector/storage";
import { Effect, Layer, type Duration } from "effect";
import { Atom } from "effect/reactivity";

export type { RevalidateConnectorArg };

interface AtomReadWrite {
  <A>(atom: Atom.Atom<A>): A;
  set<R, W>(atom: Atom.Writable<R, W>, value: W): void;
}

export interface ConnectorSessionOptions {
  readonly sessionStorage?: ConnectorKeyValueStorage | null;
  readonly fetch?: typeof globalThis.fetch;
  readonly timeout?: Duration.Input;
}

/**
 * Owns the connector runtime and exposes its session state through atoms.
 * The client-runtime ConnectorSession service owns operation sequencing,
 * credential validation/storage, retry candidacy, and health probing; this
 * adapter only mirrors its state into the reactive store.
 */
export const createConnectorSession = (
  options: ConnectorSessionOptions = {},
) => {
  const sessionStorage =
    options.sessionStorage === undefined
      ? browserSessionStorage()
      : options.sessionStorage;
  const storageLayer = layerConnectorStorage(sessionStorage);
  const connectionLayer = layerConnectorConnection.pipe(
    Layer.provide(storageLayer),
  );
  const connectorLayer = layerConnectorSession({
    timeout: options.timeout,
    fetch: options.fetch,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        connectionLayer,
        layerConnectorHttpCache,
        layerConnectorHealth,
      ),
    ),
  );

  /**
   * One connector runtime per browser page, backed by the client-runtime layers.
   */
  const runtime = Atom.keepAlive(Atom.runtime(connectorLayer));

  const stateAtom = Atom.make<ConnectorState>({
    status: "initializing",
  }).pipe(Atom.keepAlive, Atom.withLabel("web:connector:state"));

  const sessionSink = (context: AtomReadWrite): ConnectorSessionSink => ({
    getState: () => context(stateAtom),
    setState: (state) => context.set(stateAtom, state),
    setHealthState: () => {},
  });

  const initializeConnector = Effect.fn("initializeConnector")(function* (
    get: Atom.AtomContext,
  ) {
    const session = yield* RuntimeConnectorSession;
    return yield* session.initialize(sessionSink(get));
  });

  /**
   * Keep-alive atom effect: mounting it reads/validates once per page and its
   * cached AsyncResult prevents Strict Mode or remounts from consuming the
   * fragment twice.
   */
  const initializeAtom = runtime
    .atom(initializeConnector)
    .pipe(Atom.keepAlive, Atom.withLabel("web:connector:initialize"));

  const authenticateConnector = Effect.fn("authenticateConnector")(function* (
    credentials: ConnectorCredentials,
    get: Atom.FnContext,
  ) {
    const session = yield* RuntimeConnectorSession;
    yield* session.authenticate(credentials, sessionSink(get));
  });

  const authenticateAtom = runtime.fn<ConnectorCredentials>()(
    authenticateConnector,
  );

  const revalidateConnector = Effect.fn("revalidateConnector")(function* (
    previous: RevalidateConnectorArg,
    get: Atom.FnContext,
  ) {
    const session = yield* RuntimeConnectorSession;
    yield* session.revalidate(previous, sessionSink(get));
  });

  const revalidateAtom =
    runtime.fn<RevalidateConnectorArg>()(revalidateConnector);

  /**
   * Background revalidation while connected: stays in the connected state
   * until the check resolves, then applies the result (connection-lost on a
   * failed check) unless the session changed while the request was in flight.
   */
  const monitorConnector = Effect.fn("monitorConnector")(function* (
    snapshot: Exclude<RevalidateConnectorArg, null>,
    get: Atom.FnContext,
  ) {
    const session = yield* RuntimeConnectorSession;
    yield* session.monitor(snapshot, sessionSink(get));
  });

  const monitorAtom =
    runtime.fn<Exclude<RevalidateConnectorArg, null>>()(monitorConnector);

  const disconnectConnector = Effect.fn("disconnectConnector")(function* (
    _arg: void,
    get: Atom.FnContext,
  ) {
    const session = yield* RuntimeConnectorSession;
    yield* session.disconnect(sessionSink(get));
  });

  const disconnectAtom = runtime.fn<void>()(disconnectConnector);

  return {
    runtime,
    stateAtom,
    initializeAtom,
    authenticateAtom,
    revalidateAtom,
    monitorAtom,
    disconnectAtom,
  };
};

export type ConnectorSession = ReturnType<typeof createConnectorSession>;
export type ConnectorRuntime = ConnectorSession["runtime"];
