import {
  ConnectorConnection,
  layerConnectorConnection,
} from "@opencode-bazook/client-runtime/connector/connection";
import {
  connectorBaseUrl,
  isValidConnectorPort,
  type ConnectorCredentials,
} from "@opencode-bazook/client-runtime/connector/credentials";
import {
  ConnectorUnauthorized,
  type ConnectorClientError,
} from "@opencode-bazook/client-runtime/connector/failure";
import {
  ConnectorHealth,
  layerConnectorHealth,
} from "@opencode-bazook/client-runtime/connector/health";
import {
  ConnectorHttpCache,
  layerConnectorHttpCache,
} from "@opencode-bazook/client-runtime/connector/http-cache";
import {
  browserSessionStorage,
  layerConnectorStorage,
  type ConnectorKeyValueStorage,
} from "@opencode-bazook/client-runtime/connector/storage";
import type {
  ConnectorDescriptor,
  DeploymentRequest,
} from "@opencode-bazook/contracts";
import { Duration, Effect, Layer, Option, Result } from "effect";
import { Atom } from "effect/reactivity";
import {
  ConnectorHealthIntervalMs,
  ConnectorMonitorIntervalMs,
  ConnectorRetryIntervalMs,
  deriveConnectorLifecycle,
} from "#/lib/connector-lifecycle.ts";
import {
  connectorConnectedSnapshot,
  describeConnectorFailure,
  describeConnectorHealthFailure,
  fragmentErrorNotice,
  isConnectorRetryable,
  type ConnectorConnectedSnapshot,
  type ConnectorHealthState,
  type ConnectorState,
  type DisconnectedNotice,
} from "#/lib/connector-state.ts";

export type RevalidateConnectorArg = ConnectorConnectedSnapshot | null;

export interface GetDeploymentArg {
  readonly id: string;
  readonly afterSeq?: number;
}

type CredentialOrigin = "fragment" | "stored" | "manual";

interface ConnectorCandidate {
  readonly origin: CredentialOrigin;
  readonly credentials: ConnectorCredentials;
}

interface RetryProgress {
  readonly attempts: number;
  readonly port: number;
}

interface ConnectorAtomWriter {
  set<R, W>(atom: Atom.Writable<R, W>, value: W): void;
}

export interface ConnectorAtomsOptions {
  readonly sessionStorage?: ConnectorKeyValueStorage | null;
  readonly fetch?: typeof globalThis.fetch;
  readonly timeout?: Duration.Input;
  readonly retryInterval?: Duration.Input;
  readonly healthInterval?: Duration.Input;
  readonly monitorInterval?: Duration.Input;
}

export const createConnectorAtoms = (options: ConnectorAtomsOptions = {}) => {
  const retryInterval =
    options.retryInterval ?? Duration.millis(ConnectorRetryIntervalMs);
  const healthInterval =
    options.healthInterval ?? Duration.millis(ConnectorHealthIntervalMs);
  const monitorInterval =
    options.monitorInterval ?? Duration.millis(ConnectorMonitorIntervalMs);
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

  const healthStateAtom = Atom.make<ConnectorHealthState>({
    status: "idle",
  }).pipe(Atom.keepAlive, Atom.withLabel("web:connector:health"));

  const healthPortAtom = Atom.make<number | undefined>(undefined).pipe(
    Atom.keepAlive,
    Atom.withLabel("web:connector:health-port"),
  );

  const retryProgressAtom = Atom.make<RetryProgress | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel("web:connector:retry-progress"),
  );

  const retryAttemptsAtom = Atom.make(
    (get) => get(retryProgressAtom)?.attempts ?? 0,
  ).pipe(Atom.keepAlive, Atom.withLabel("web:connector:retry-attempts"));

  const connectorHttpFor = Effect.fn("connectorHttpFor")(function* (
    credentials: ConnectorCredentials,
  ) {
    const httpCache = yield* ConnectorHttpCache;
    return yield* httpCache.get({
      baseUrl: connectorBaseUrl(credentials.port),
      token: credentials.token,
      timeout: options.timeout,
      fetch: options.fetch,
    });
  });

  const requestDescriptor = Effect.fn("requestDescriptor")(function* (
    credentials: ConnectorCredentials,
  ): Effect.fn.Return<
    ConnectorDescriptor,
    ConnectorClientError,
    ConnectorHttpCache
  > {
    const http = yield* connectorHttpFor(credentials);
    return yield* http.describe();
  });

  const activeConnectorHttp = Effect.fn("activeConnectorHttp")(function* () {
    const connection = yield* ConnectorConnection;
    const stored = yield* connection.load();
    if (Option.isNone(stored)) {
      return yield* Effect.fail(
        new ConnectorUnauthorized({
          message: "No Connector session is available",
          reason: "missing_credential",
        }),
      );
    }
    return yield* connectorHttpFor(stored.value);
  });

  const awsIdentityAtom = runtime
    .atom(
      Effect.fn("awsIdentityAtom")(function* () {
        const http = yield* activeConnectorHttp();
        return yield* http.awsIdentity();
      }),
    )
    .pipe(Atom.withLabel("web:deployment:identity"));

  const listDeploymentsAtom = runtime
    .atom(
      Effect.fn("listDeploymentsAtom")(function* () {
        const http = yield* activeConnectorHttp();
        return yield* http.listDeployments();
      }),
    )
    .pipe(Atom.withLabel("web:deployment:list"));

  const createDeploymentAtom = runtime.fn<DeploymentRequest>()(
    Effect.fn("createDeploymentAtom")(function* (
      request: DeploymentRequest,
      _get: Atom.FnContext,
    ) {
      const http = yield* activeConnectorHttp();
      return yield* http.createDeployment(request);
    }),
  );

  const getDeploymentAtom = runtime.fn<GetDeploymentArg>()(
    Effect.fn("getDeploymentAtom")(function* (
      args: GetDeploymentArg,
      _get: Atom.FnContext,
    ) {
      const http = yield* activeConnectorHttp();
      return yield* http.getDeployment(
        args.id,
        args.afterSeq === undefined ? undefined : { afterSeq: args.afterSeq },
      );
    }),
  );

  const deleteDeploymentAtom = runtime.fn<GetDeploymentArg>()(
    Effect.fn("deleteDeploymentAtom")(function* (
      args: GetDeploymentArg,
      _get: Atom.FnContext,
    ) {
      const http = yield* activeConnectorHttp();
      return yield* http.deleteDeployment(args.id);
    }),
  );

  const revealDeploymentPasswordAtom = runtime.fn<GetDeploymentArg>()(
    Effect.fn("revealDeploymentPasswordAtom")(function* (
      args: GetDeploymentArg,
      _get: Atom.FnContext,
    ) {
      const http = yield* activeConnectorHttp();
      return yield* http.revealDeploymentPassword(args.id);
    }),
  );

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
    // verified session. Only a stored session that the connector rejects with
    // 401 is cleared; fragment and manual 401 keep the prior session.
    if (outcome.clearCredentials && origin === "stored") {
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
    credentials: ConnectorCredentials,
    get: Atom.FnContext,
  ) {
    const operation = beginExplicitOperation();
    const previous = connectorConnectedSnapshot(get(stateAtom));
    get.set(stateAtom, {
      status: "connecting",
      port: credentials.port,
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

  const authenticateAtom = runtime.fn<ConnectorCredentials>()(
    authenticateConnector,
  );

  let latestHealthProbe = 0;
  const probeConnectorHealth = Effect.fn("probeConnectorHealth")(function* (
    port: number,
    get: ConnectorAtomWriter,
  ) {
    const probe = ++latestHealthProbe;
    if (!isValidConnectorPort(port)) {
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

  const revalidateStored = Effect.fn("revalidateStored")(function* (
    previous: RevalidateConnectorArg,
    background: boolean,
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
        if (!background || get(stateAtom).status === "connected") {
          get.set(stateAtom, { status: "disconnected" });
        }
        return;
      }
      candidate = { origin: "stored", credentials: stored.value };
    }
    if (!isCurrentOperation(operation)) {
      return;
    }
    const snapshot = previous ?? connectorConnectedSnapshot(get(stateAtom));

    if (!background) {
      get.set(stateAtom, {
        status: "connecting",
        port: candidate.credentials.port,
        ...(snapshot === undefined ? {} : { previous: snapshot }),
      });
    }
    const next = yield* attemptCandidate(operation, candidate, snapshot);
    if (next === undefined) {
      return;
    }
    if (background) {
      const current = get(stateAtom);
      if (
        current.status !== "connected" ||
        current.port !== candidate.credentials.port
      ) {
        return;
      }
    }
    get.set(stateAtom, next);
  });

  const revalidateConnector = Effect.fn("revalidateConnector")(function* (
    previous: RevalidateConnectorArg,
    get: Atom.FnContext,
  ) {
    yield* revalidateStored(previous, false, get);
  });

  const revalidateAtom =
    runtime.fn<RevalidateConnectorArg>()(revalidateConnector);

  /**
   * Background revalidation while connected: stays in the connected state
   * until the check resolves, then applies the result (connection-lost on a
   * failed check) unless the session changed while the request was in flight.
   */
  const monitorConnector = Effect.fn("monitorConnector")(function* (
    snapshot: ConnectorConnectedSnapshot,
    get: Atom.FnContext,
  ) {
    yield* revalidateStored(snapshot, true, get);
  });

  const monitorAtom =
    runtime.fn<ConnectorConnectedSnapshot>()(monitorConnector);

  const disconnectConnector = Effect.fn("disconnectConnector")(function* (
    _arg: void,
    get: Atom.FnContext,
  ) {
    const operation = beginExplicitOperation();
    const connection = yield* ConnectorConnection;
    const httpCache = yield* ConnectorHttpCache;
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

  // Retry attempts and scheduling live in the singleton connector runtime.
  // The schedule atom sleeps after each attempt completes, and its effect is
  // interrupted when the state, target port, or controller mount changes.
  const retryScheduleAtom = runtime
    .atom((get) => {
      const state = get(stateAtom);
      return Effect.gen(function* () {
        const progress = get.once(retryProgressAtom);
        const lifecycle = deriveConnectorLifecycle(state, {
          retryAttemptPort: progress?.port,
        });
        if (lifecycle.retry.active) {
          const port = lifecycle.port;
          if (port === undefined) {
            return;
          }
          if (progress === null || progress.port !== port) {
            get.set(retryProgressAtom, { attempts: 0, port });
          }
          yield* Effect.sleep(retryInterval);
          const latest = get.once(retryProgressAtom);
          get.set(retryProgressAtom, {
            attempts:
              latest !== null && latest.port === port ? latest.attempts + 1 : 1,
            port,
          });
          get.registry.set(revalidateAtom, lifecycle.retry.revalidateArg);
          return;
        }
        if (progress !== null && lifecycle.retry.resetAttempts) {
          get.set(retryProgressAtom, null);
        }
      });
    })
    .pipe(Atom.withLabel("web:connector:retry-schedule"));

  // Health polling runs one probe at a time. The effect is interrupted and the
  // in-flight request aborted when the port, connector state, or mount changes.
  const healthScheduleAtom = runtime
    .atom((get) => {
      const lifecycle = deriveConnectorLifecycle(get(stateAtom), {
        healthPort: get(healthPortAtom),
      });
      const port = lifecycle.health.probePort;
      if (port === undefined) {
        return Effect.void;
      }
      return Effect.forever(
        Effect.gen(function* () {
          yield* probeConnectorHealth(port, get);
          yield* Effect.sleep(healthInterval);
        }),
      ).pipe(Effect.asVoid);
    })
    .pipe(Atom.withLabel("web:connector:health-schedule"));

  // While connected, quietly revalidate about every five seconds. The effect
  // is interrupted and restarts when the connector session changes, and the
  // controller's focus/visibility listeners trigger the same monitor atom.
  const monitorScheduleAtom = runtime
    .atom((get) => {
      const snapshot = deriveConnectorLifecycle(get(stateAtom)).monitor
        .revalidateArg;
      if (snapshot === undefined) {
        return Effect.void;
      }
      return Effect.gen(function* () {
        yield* Effect.sleep(monitorInterval);
        get.registry.set(monitorAtom, snapshot);
      });
    })
    .pipe(Atom.withLabel("web:connector:monitor-schedule"));

  const controllerAtom = Atom.make((get) => {
    get.mount(initializeAtom);
    get.mount(authenticateAtom);
    get.mount(revalidateAtom);
    get.mount(probeHealthAtom);
    get.mount(disconnectAtom);
    get.mount(retryScheduleAtom);
    get.mount(healthScheduleAtom);
    get.mount(monitorScheduleAtom);
    return undefined;
  }).pipe(Atom.withLabel("web:connector:controller"));

  return {
    runtime,
    stateAtom,
    healthStateAtom,
    healthPortAtom,
    retryAttemptsAtom,
    awsIdentityAtom,
    listDeploymentsAtom,
    createDeploymentAtom,
    getDeploymentAtom,
    deleteDeploymentAtom,
    revealDeploymentPasswordAtom,
    initializeAtom,
    authenticateAtom,
    probeHealthAtom,
    revalidateAtom,
    monitorAtom,
    disconnectAtom,
    controllerAtom,
  };
};

const defaultAtoms = createConnectorAtoms();

export const connectorRuntime = defaultAtoms.runtime;
export const connectorStateAtom = defaultAtoms.stateAtom;
export const connectorHealthStateAtom = defaultAtoms.healthStateAtom;
export const connectorHealthPortAtom = defaultAtoms.healthPortAtom;
export const connectorRetryAttemptsAtom = defaultAtoms.retryAttemptsAtom;
export const connectorAwsIdentityAtom = defaultAtoms.awsIdentityAtom;
export const listDeploymentsAtom = defaultAtoms.listDeploymentsAtom;
export const createDeploymentAtom = defaultAtoms.createDeploymentAtom;
export const getDeploymentAtom = defaultAtoms.getDeploymentAtom;
export const deleteDeploymentAtom = defaultAtoms.deleteDeploymentAtom;
export const revealDeploymentPasswordAtom =
  defaultAtoms.revealDeploymentPasswordAtom;
export const initializeConnectorAtom = defaultAtoms.initializeAtom;
export const authenticateConnectorAtom = defaultAtoms.authenticateAtom;
export const probeConnectorHealthAtom = defaultAtoms.probeHealthAtom;
export const revalidateConnectorAtom = defaultAtoms.revalidateAtom;
export const monitorConnectorAtom = defaultAtoms.monitorAtom;
export const disconnectConnectorAtom = defaultAtoms.disconnectAtom;
export const connectorControllerAtom = defaultAtoms.controllerAtom;
