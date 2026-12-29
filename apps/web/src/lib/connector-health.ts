import {
  ConnectorHealth,
  connectorBaseUrl,
  isValidConnectorPort,
} from "@opencode-bazook/client-runtime";
import { Effect, Result, type Duration } from "effect";
import { Atom } from "effect/reactivity";
import type { ConnectorRuntime } from "#/lib/connector-session.ts";
import {
  describeConnectorHealthFailure,
  type ConnectorHealthState,
} from "#/lib/connector-state.ts";

interface ConnectorHealthWriter {
  set<R, W>(atom: Atom.Writable<R, W>, value: W): void;
}

export interface ConnectorHealthOptions {
  readonly fetch?: typeof globalThis.fetch;
  readonly timeout?: Duration.Input;
}

/**
 * Owns unauthenticated connector health probing and its visible state.
 */
export const createConnectorHealth = (
  runtime: ConnectorRuntime,
  options: ConnectorHealthOptions = {},
) => {
  const healthStateAtom = Atom.make<ConnectorHealthState>({
    status: "idle",
  }).pipe(Atom.keepAlive, Atom.withLabel("web:connector:health"));

  const healthPortAtom = Atom.make<number | undefined>(undefined).pipe(
    Atom.keepAlive,
    Atom.withLabel("web:connector:health-port"),
  );

  let latestHealthProbe = 0;
  const probeConnectorHealth = Effect.fn("probeConnectorHealth")(function* (
    port: number,
    get: ConnectorHealthWriter,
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

  return {
    healthStateAtom,
    healthPortAtom,
    probeConnectorHealth,
    probeHealthAtom,
  };
};

export type ConnectorHealthAtoms = ReturnType<typeof createConnectorHealth>;
