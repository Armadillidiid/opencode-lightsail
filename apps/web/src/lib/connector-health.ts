import { ConnectorSession } from "@opencode-bazook/client-runtime/connector/session";
import type { ConnectorHealthState } from "@opencode-bazook/client-runtime/connector/session-state";
import { Effect } from "effect";
import { Atom } from "effect/reactivity";
import type { ConnectorRuntime } from "#/lib/connector-session.ts";

interface ConnectorHealthWriter {
  set<R, W>(atom: Atom.Writable<R, W>, value: W): void;
}

/**
 * Owns the visible health state atoms while delegating unauthenticated
 * connector health probing to the client-runtime ConnectorSession service.
 */
export const createConnectorHealth = (runtime: ConnectorRuntime) => {
  const healthStateAtom = Atom.make<ConnectorHealthState>({
    status: "idle",
  }).pipe(Atom.keepAlive, Atom.withLabel("web:connector:health"));

  const healthPortAtom = Atom.make<number | undefined>(undefined).pipe(
    Atom.keepAlive,
    Atom.withLabel("web:connector:health-port"),
  );

  const probeConnectorHealth = Effect.fn("probeConnectorHealth")(function* (
    port: number,
    get: ConnectorHealthWriter,
  ) {
    const session = yield* ConnectorSession;
    yield* session.probeHealth(port, {
      getState: () => ({ status: "initializing" }),
      setState: () => {},
      setHealthState: (health) => get.set(healthStateAtom, health),
    });
  });

  const probeHealthAtom = runtime.fn<number>()(probeConnectorHealth);

  return {
    healthStateAtom,
    healthPortAtom,
    probeConnectorHealth,
    probeHealthAtom,
  };
};

export type ConnectorHealthAtoms = ReturnType<typeof createConnectorHealth>;
