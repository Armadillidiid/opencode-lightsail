import {
  ConnectorConnection,
  ConnectorHealth,
  ConnectorHttpCache,
  browserSessionStorage,
  connectorBaseUrl,
  isValidConnectorPort,
  isValidConnectorToken,
  layerConnectorConnection,
  layerConnectorHealth,
  layerConnectorHttpCache,
  layerConnectorStorage,
  type ConnectorClientError,
  type ConnectorCredentials,
  type ConnectorKeyValueStorage,
} from "@opencode-bazook/client-runtime";
import type { ConnectorDescriptor } from "@opencode-bazook/contracts";
import { Effect, Layer, Option, Redacted, Result, type Duration } from "effect";
import { Atom } from "effect/reactivity";
import {
  connectorConnectedSnapshot,
  describeConnectorFailure,
  describeConnectorHealthFailure,
  fragmentErrorNotice,
  isConnectorRetryable,
  type ConnectorAuthValidationError,
  type ConnectorConnectedSnapshot,
  type ConnectorHealthState,
  type ConnectorState,
  type DisconnectedNotice,
} from "#/lib/connector-state.ts";

export type RevalidateConnectorArg = ConnectorConnectedSnapshot | null;

export interface AuthenticateConnectorArg {
  readonly token: string;
  readonly port: number;
}

type CredentialOrigin = "fragment" | "stored" | "manual";

interface ConnectorCandidate {
  readonly origin: CredentialOrigin;
  readonly credentials: ConnectorCredentials;
}

export interface ConnectorAtomsOptions {
  readonly sessionStorage?: ConnectorKeyValueStorage | null;
  readonly fetch?: typeof globalThis.fetch;
  readonly timeout?: Duration.Input;
}

export const createConnectorAtoms = (options: ConnectorAtomsOptions = {}) => {
  const sessionStorage =
    options.sessionStorage === undefined
      ? browserSessionStorage()
      : options.sessionStorage;
  const storageLayer = layerConnectorStorage(sessionStorage);
  const connectorLayer = Layer.mergeAll(
    layerConnectorConnection.pipe(Layer.provideMerge(storageLayer)),
    layerConnectorHttpCache,
    layerConnectorHealth,
  );

  /**
   * One connector runtime per browser page, backed by the client-runtime layers.
   * The connection service owns the token in memory and per-tab sessionStorage.
   */
  const runtime = Atom.keepAlive(Atom.runtime(connectorLayer));

  const stateAtom = Atom.make<ConnectorState>({
    status: "initializing",
  }).pipe(Atom.keepAlive, Atom.withLabel("web:connector:state"));

  const authErrorAtom = Atom.make<ConnectorAuthValidationError | undefined>(
    undefined,
  ).pipe(Atom.keepAlive, Atom.withLabel("web:connector:auth-error"));

  const healthStateAtom = Atom.make<ConnectorHealthState>({
    status: "idle",
  }).pipe(Atom.keepAlive, Atom.withLabel("web:connector:health"));

  const requestDescriptor = Effect.fn("requestDescriptor")(function* (
    credentials: ConnectorCredentials,
  ): Effect.fn.Return<
    ConnectorDescriptor,
    ConnectorClientError,
    ConnectorHttpCache
  > {
    const httpCache = yield* ConnectorHttpCache;
    const http = yield* httpCache.get({
      baseUrl: connectorBaseUrl(credentials.port),
      token: credentials.token,
      timeout: options.timeout,
      fetch: options.fetch,
    });
    return yield* http.describe();
  });

  let latestOperation = 0;
  let activeExplicitOperation: number | undefined;
  const beginExplicitOperation = () => {
    const operation = ++latestOperation;
    activeExplicitOperation = operation;
    return operation;
  };
  const beginRevalidateOperation = (): number | undefined => {
    // Background retries (the auto-retry timer and Retry now/Check actions
    // share this path) must not supersede an in-flight explicit initialize,
    // manual authentication, or disconnect.
    if (activeExplicitOperation !== undefined) {
      return undefined;
    }
    return ++latestOperation;
  };
  const finishExplicitOperation = (operation: number) => {
    if (activeExplicitOperation === operation) {
      activeExplicitOperation = undefined;
    }
  };
  const isCurrentOperation = (operation: number) =>
    operation === latestOperation;

  const validateCredentials = Effect.fn("validateCredentials")(function* (
    operation: number,
    credentials: ConnectorCredentials,
    origin: CredentialOrigin,
    previous?: ConnectorConnectedSnapshot,
  ): Effect.fn.Return<
    ConnectorState | undefined,
    never,
    ConnectorConnection | ConnectorHttpCache
  > {
    const connection = yield* ConnectorConnection;
    const httpCache = yield* ConnectorHttpCache;
    const result = yield* Effect.result(requestDescriptor(credentials));
    // A newer initialize, authenticate, revalidate, or disconnect supersedes
    // this operation. Stale completions must not publish state, save
    // credentials, clear a newer session, or invalidate its cache.
    if (!isCurrentOperation(operation)) {
      return undefined;
    }
    if (Result.isSuccess(result)) {
      if (origin === "fragment" || origin === "manual") {
        // Candidate credentials stay in memory until the connector confirms
        // them. The validation and storage schema agree, so a save failure
        // here is an invariant violation, not a user error.
        yield* Effect.orDie(connection.save(credentials));
      }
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
    // A rejected candidate is discarded without touching any previously
    // verified session. A stored session or manual attempt that the connector
    // rejects with 401 is cleared; fragment 401 keeps the prior session.
    if (
      outcome.clearCredentials &&
      (origin === "stored" || origin === "manual")
    ) {
      yield* connection.clear();
    }
    // Keep validated clients for transport retries, but drop a rejected
    // candidate and any credential that was cleared.
    if (
      outcome.clearCredentials ||
      origin === "fragment" ||
      origin === "manual"
    ) {
      yield* httpCache.invalidate();
    }
    return outcome.state;
  });

  // Credentials from a fragment or manual entry stay in memory until the
  // connector confirms them. Retry revalidates this pending candidate instead
  // of falling back to sessionStorage, which still holds only verified
  // sessions.
  let pendingCandidate: ConnectorCandidate | undefined;

  const attemptCandidate = Effect.fn("attemptCandidate")(function* (
    operation: number,
    candidate: ConnectorCandidate,
    previous?: ConnectorConnectedSnapshot,
  ): Effect.fn.Return<
    ConnectorState | undefined,
    never,
    ConnectorConnection | ConnectorHttpCache
  > {
    if (candidate.origin !== "stored" && isCurrentOperation(operation)) {
      pendingCandidate = candidate;
    }
    const next = yield* validateCredentials(
      operation,
      candidate.credentials,
      candidate.origin,
      previous,
    );
    if (next === undefined) {
      return undefined;
    }
    if (!isConnectorRetryable(next)) {
      pendingCandidate = undefined;
    }
    return next;
  });

  const initializeConnector = Effect.fn("initializeConnector")(function* (
    get: Atom.AtomContext,
  ): Effect.fn.Return<
    ConnectorState | undefined,
    never,
    ConnectorConnection | ConnectorHttpCache
  > {
    const operation = beginExplicitOperation();
    pendingCandidate = undefined;
    get.set(stateAtom, { status: "initializing" });
    const connection = yield* ConnectorConnection;
    const httpCache = yield* ConnectorHttpCache;
    const fragment = yield* Effect.result(connection.takeFragment());
    if (!isCurrentOperation(operation)) {
      finishExplicitOperation(operation);
      return undefined;
    }

    let candidate: ConnectorCandidate | undefined;
    let notice: DisconnectedNotice | undefined;
    if (Result.isSuccess(fragment)) {
      candidate = { origin: "fragment", credentials: fragment.success };
    } else if (fragment.failure.reason === "missing-fragment") {
      const stored = yield* connection.load();
      if (!isCurrentOperation(operation)) {
        finishExplicitOperation(operation);
        return undefined;
      }
      if (Option.isSome(stored)) {
        candidate = { origin: "stored", credentials: stored.value };
      }
    } else {
      // An invalid handoff fragment is an explicit connect attempt; clear any
      // previously stored session so the next reload cannot silently reconnect
      // with stale credentials.
      yield* connection.clear();
      notice = fragmentErrorNotice(fragment.failure.reason);
    }

    if (candidate === undefined) {
      yield* httpCache.invalidate();
      const next: ConnectorState =
        notice === undefined
          ? { status: "disconnected" }
          : { status: "disconnected", notice };
      get.set(stateAtom, next);
      finishExplicitOperation(operation);
      return next;
    }

    get.set(stateAtom, {
      status: "connecting",
      port: candidate.credentials.port,
    });
    const next = yield* attemptCandidate(operation, candidate);
    if (next === undefined) {
      finishExplicitOperation(operation);
      return undefined;
    }
    get.set(stateAtom, next);
    finishExplicitOperation(operation);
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

  const authenticateConnector = Effect.fn("authenticateConnector")(function* (
    input: AuthenticateConnectorArg,
    get: Atom.FnContext,
  ) {
    if (
      typeof input.token !== "string" ||
      !isValidConnectorToken(input.token)
    ) {
      get.set(authErrorAtom, {
        field: "token",
        reason: "invalid-token-format",
        message: "Connector token format is invalid",
      });
      return;
    }
    if (typeof input.port !== "number" || !isValidConnectorPort(input.port)) {
      get.set(authErrorAtom, {
        field: "port",
        reason: "invalid-port",
        message: "Connector port must be between 1 and 65535",
      });
      return;
    }
    const operation = beginExplicitOperation();
    get.set(authErrorAtom, undefined);
    const previous = connectorConnectedSnapshot(get(stateAtom));
    const credentials: ConnectorCredentials = {
      token: Redacted.make(input.token),
      port: input.port,
    };
    get.set(stateAtom, {
      status: "connecting",
      port: input.port,
      ...(previous === undefined ? {} : { previous }),
    });
    const next = yield* attemptCandidate(
      operation,
      { origin: "manual", credentials },
      previous,
    );
    if (next !== undefined) {
      get.set(stateAtom, next);
    }
    finishExplicitOperation(operation);
  });

  const authenticateAtom = runtime.fn<AuthenticateConnectorArg>()(
    authenticateConnector,
  );

  const clearAuthError = Effect.fn("clearConnectorAuthError")(
    (_arg: void, get: Atom.FnContext) =>
      Effect.sync(() => {
        get.set(authErrorAtom, undefined);
      }),
  );

  const clearAuthErrorAtom = runtime.fn<void>()(clearAuthError);

  let latestHealthProbe = 0;
  const probeConnectorHealth = Effect.fn("probeConnectorHealth")(function* (
    port: number,
    get: Atom.FnContext,
  ) {
    const probe = ++latestHealthProbe;
    if (typeof port !== "number" || !isValidConnectorPort(port)) {
      get.set(healthStateAtom, { status: "invalid-port", port });
      return;
    }
    get.set(healthStateAtom, { status: "checking", port });
    const health = yield* ConnectorHealth;
    const result = yield* Effect.result(
      health.probe({
        baseUrl: connectorBaseUrl(port),
        timeout: options.timeout,
        fetch: options.fetch,
      }),
    );
    if (probe !== latestHealthProbe) {
      return;
    }
    if (Result.isSuccess(result)) {
      get.set(healthStateAtom, { status: "detected", port });
      return;
    }
    get.set(
      healthStateAtom,
      describeConnectorHealthFailure(result.failure, port),
    );
  });

  const probeHealthAtom = runtime.fn<number>()(probeConnectorHealth);

  const revalidateConnector = Effect.fn("revalidateConnector")(function* (
    previous: RevalidateConnectorArg,
    get: Atom.FnContext,
  ) {
    const operation = beginRevalidateOperation();
    if (operation === undefined) {
      return;
    }
    const connection = yield* ConnectorConnection;
    const httpCache = yield* ConnectorHttpCache;
    let candidate: ConnectorCandidate;
    if (pendingCandidate !== undefined) {
      candidate = pendingCandidate;
    } else {
      const stored = yield* connection.load();
      if (!isCurrentOperation(operation)) {
        return;
      }
      if (Option.isNone(stored)) {
        yield* httpCache.invalidate();
        get.set(stateAtom, { status: "disconnected" });
        return;
      }
      candidate = { origin: "stored", credentials: stored.value };
    }
    if (!isCurrentOperation(operation)) {
      return;
    }
    const snapshot = previous ?? connectorConnectedSnapshot(get(stateAtom));
    get.set(stateAtom, {
      status: "connecting",
      port: candidate.credentials.port,
      ...(snapshot === undefined ? {} : { previous: snapshot }),
    });
    const next = yield* attemptCandidate(operation, candidate, snapshot);
    if (next !== undefined) {
      get.set(stateAtom, next);
    }
  });

  const revalidateAtom =
    runtime.fn<RevalidateConnectorArg>()(revalidateConnector);

  const disconnectConnector = Effect.fn("disconnectConnector")(function* (
    _arg: void,
    get: Atom.FnContext,
  ) {
    const operation = beginExplicitOperation();
    const connection = yield* ConnectorConnection;
    const httpCache = yield* ConnectorHttpCache;
    if (!isCurrentOperation(operation)) {
      finishExplicitOperation(operation);
      return;
    }
    pendingCandidate = undefined;
    yield* connection.clear();
    yield* httpCache.invalidate();
    if (!isCurrentOperation(operation)) {
      finishExplicitOperation(operation);
      return;
    }
    get.set(stateAtom, { status: "disconnected" });
    finishExplicitOperation(operation);
  });

  const disconnectAtom = runtime.fn<void>()(disconnectConnector);

  return {
    runtime,
    stateAtom,
    authErrorAtom,
    healthStateAtom,
    initializeAtom,
    authenticateAtom,
    clearAuthErrorAtom,
    probeHealthAtom,
    revalidateAtom,
    disconnectAtom,
  };
};

const defaultAtoms = createConnectorAtoms();

export const connectorRuntime = defaultAtoms.runtime;
export const connectorStateAtom = defaultAtoms.stateAtom;
export const connectorAuthErrorAtom = defaultAtoms.authErrorAtom;
export const connectorHealthStateAtom = defaultAtoms.healthStateAtom;
export const initializeConnectorAtom = defaultAtoms.initializeAtom;
export const authenticateConnectorAtom = defaultAtoms.authenticateAtom;
export const clearConnectorAuthErrorAtom = defaultAtoms.clearAuthErrorAtom;
export const probeConnectorHealthAtom = defaultAtoms.probeHealthAtom;
export const revalidateConnectorAtom = defaultAtoms.revalidateAtom;
export const disconnectConnectorAtom = defaultAtoms.disconnectAtom;
