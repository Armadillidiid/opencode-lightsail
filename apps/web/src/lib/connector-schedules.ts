import {
  ConnectorHealthIntervalMs,
  ConnectorMonitorIntervalMs,
  ConnectorRetryIntervalMs,
} from "@opencode-bazook/client-runtime/connector/lifecycle";
import {
  deriveConnectorHealthSchedule,
  deriveConnectorMonitorSchedule,
  deriveConnectorRetrySchedule,
  nextConnectorRetryProgress,
  type ConnectorRetryProgress,
} from "@opencode-bazook/client-runtime/connector/schedules";
import { Duration, Effect } from "effect";
import { Atom } from "effect/reactivity";
import type { ConnectorHealthAtoms } from "#/lib/connector-health.ts";
import type { ConnectorSession } from "#/lib/connector-session.ts";

export interface ConnectorSchedulesOptions {
  readonly retryInterval?: Duration.Input;
  readonly healthInterval?: Duration.Input;
  readonly monitorInterval?: Duration.Input;
}

/**
 * Owns retry, health, and connection-monitor scheduling plus the singleton
 * controller atom that mounts them alongside the session atoms. Schedule
 * decisions come from the pure client-runtime lifecycle helpers; this module
 * only executes the resulting effects with the configured intervals.
 */
export const createConnectorSchedules = (
  session: ConnectorSession,
  health: ConnectorHealthAtoms,
  options: ConnectorSchedulesOptions = {},
) => {
  const retryInterval =
    options.retryInterval ?? Duration.millis(ConnectorRetryIntervalMs);
  const healthInterval =
    options.healthInterval ?? Duration.millis(ConnectorHealthIntervalMs);
  const monitorInterval =
    options.monitorInterval ?? Duration.millis(ConnectorMonitorIntervalMs);
  const {
    runtime,
    stateAtom,
    initializeAtom,
    authenticateAtom,
    revalidateAtom,
    monitorAtom,
    disconnectAtom,
  } = session;
  const { healthPortAtom, probeHealthAtom, probeConnectorHealth } = health;

  const retryProgressAtom = Atom.make<ConnectorRetryProgress | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel("web:connector:retry-progress"),
  );

  const retryAttemptsAtom = Atom.make(
    (get) => get(retryProgressAtom)?.attempts ?? 0,
  ).pipe(Atom.keepAlive, Atom.withLabel("web:connector:retry-attempts"));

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
      const port = decision.port;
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
    retryAttemptsAtom,
    controllerAtom,
  };
};

export type ConnectorSchedules = ReturnType<typeof createConnectorSchedules>;
