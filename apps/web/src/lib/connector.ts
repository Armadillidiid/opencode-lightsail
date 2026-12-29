import {
  ConnectorHealthIntervalMs,
  ConnectorMonitorIntervalMs,
  ConnectorRetryIntervalMs,
  ConnectorSession,
  browserSessionStorage,
  deriveConnectorHealthSchedule,
  deriveConnectorMonitorSchedule,
  deriveConnectorRetrySchedule,
  layerConnectorConnection,
  layerConnectorHealth,
  layerConnectorHttpCache,
  layerConnectorSession,
  layerConnectorStorage,
  nextConnectorRetryProgress,
  type ConnectorConnectedSnapshot,
  type ConnectorCredentials,
  type ConnectorHealthState,
  type ConnectorKeyValueStorage,
  type ConnectorRetryProgress,
  type ConnectorSessionSink,
  type ConnectorState,
  type RevalidateConnectorArg,
} from "@opencode-bazook/client-runtime";
import type { DeploymentRequest } from "@opencode-bazook/contracts";
import { Duration, Effect, Layer } from "effect";
import { Atom } from "effect/reactivity";

export type { RevalidateConnectorArg };

export interface GetDeploymentArg {
  readonly id: string;
  readonly afterSeq?: number;
}

export interface ConnectorAtomsOptions {
  readonly sessionStorage?: ConnectorKeyValueStorage | null;
  readonly fetch?: typeof globalThis.fetch;
  readonly timeout?: Duration.Input;
  readonly retryInterval?: Duration.Input;
  readonly healthInterval?: Duration.Input;
  readonly monitorInterval?: Duration.Input;
}

interface AtomReadWrite {
  <A>(atom: Atom.Atom<A>): A;
  set<R, W>(atom: Atom.Writable<R, W>, value: W): void;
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
   * The session service owns credential validation, sequencing, retry
   * candidacy, and health probing; this adapter only mirrors its state into
   * reactive atoms and schedules its lifecycle effects.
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

  const retryProgressAtom = Atom.make<ConnectorRetryProgress | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel("web:connector:retry-progress"),
  );

  const retryAttemptsAtom = Atom.make(
    (get) => get(retryProgressAtom)?.attempts ?? 0,
  ).pipe(Atom.keepAlive, Atom.withLabel("web:connector:retry-attempts"));

  const sessionSink = (context: AtomReadWrite): ConnectorSessionSink => ({
    getState: () => context(stateAtom),
    setState: (state) => context.set(stateAtom, state),
    setHealthState: (health) => context.set(healthStateAtom, health),
  });

  const activeConnectorHttp = Effect.fn("activeConnectorHttp")(function* () {
    const session = yield* ConnectorSession;
    return yield* session.activeHttp();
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

  const initializeConnector = Effect.fn("initializeConnector")(function* (
    get: Atom.AtomContext,
  ) {
    const session = yield* ConnectorSession;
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
    const session = yield* ConnectorSession;
    yield* session.authenticate(credentials, sessionSink(get));
  });

  const authenticateAtom = runtime.fn<ConnectorCredentials>()(
    authenticateConnector,
  );

  const probeConnectorHealth = Effect.fn("probeConnectorHealth")(function* (
    port: number,
    get: Atom.FnContext,
  ) {
    const session = yield* ConnectorSession;
    yield* session.probeHealth(port, sessionSink(get));
  });

  const probeHealthAtom = runtime.fn<number>()(probeConnectorHealth);

  const revalidateConnector = Effect.fn("revalidateConnector")(function* (
    previous: RevalidateConnectorArg,
    get: Atom.FnContext,
  ) {
    const session = yield* ConnectorSession;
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
    snapshot: ConnectorConnectedSnapshot,
    get: Atom.FnContext,
  ) {
    const session = yield* ConnectorSession;
    yield* session.monitor(snapshot, sessionSink(get));
  });

  const monitorAtom =
    runtime.fn<ConnectorConnectedSnapshot>()(monitorConnector);

  const disconnectConnector = Effect.fn("disconnectConnector")(function* (
    _arg: void,
    get: Atom.FnContext,
  ) {
    const session = yield* ConnectorSession;
    yield* session.disconnect(sessionSink(get));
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
        const decision = deriveConnectorRetrySchedule(state, progress);
        switch (decision.kind) {
          case "retry": {
            if (decision.initializeProgress) {
              get.set(retryProgressAtom, {
                attempts: 0,
                port: decision.port,
              });
            }
            yield* Effect.sleep(retryInterval);
            const latest = get.once(retryProgressAtom);
            get.set(
              retryProgressAtom,
              nextConnectorRetryProgress(latest, decision.port),
            );
            get.registry.set(revalidateAtom, decision.revalidateArg);
            return;
          }
          case "reset-progress":
            get.set(retryProgressAtom, null);
            return;
          case "idle":
            return;
        }
      });
    })
    .pipe(Atom.withLabel("web:connector:retry-schedule"));

  // Health polling runs one probe at a time. The effect is interrupted and the
  // in-flight request aborted when the port, connector state, or mount changes.
  const healthScheduleAtom = runtime
    .atom((get) => {
      const decision = deriveConnectorHealthSchedule(
        get(stateAtom),
        get(healthPortAtom),
      );
      if (decision.kind === "none") {
        return Effect.void;
      }
      return Effect.gen(function* () {
        const session = yield* ConnectorSession;
        yield* Effect.forever(
          Effect.gen(function* () {
            yield* session.probeHealth(decision.port, sessionSink(get));
            yield* Effect.sleep(healthInterval);
          }),
        );
      }).pipe(Effect.asVoid);
    })
    .pipe(Atom.withLabel("web:connector:health-schedule"));

  // While connected, quietly revalidate about every five seconds. The effect
  // is interrupted and restarts when the connector session changes, and the
  // controller's focus/visibility listeners trigger the same monitor atom.
  const monitorScheduleAtom = runtime
    .atom((get) => {
      const snapshot = deriveConnectorMonitorSchedule(get(stateAtom));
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
