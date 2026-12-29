import {
  ConnectorUnauthorized,
  type ConnectorCredentials,
  type ConnectorDescriptor,
} from "@opencode-bazook/contracts";
import { Context, Duration, Effect, Layer, Option, Result } from "effect";
import { ConnectorConnection } from "./connection.ts";
import { connectorBaseUrl, isValidConnectorPort } from "./credentials.ts";
import type { ConnectorClientError } from "./failure.ts";
import { ConnectorHealth } from "./health.ts";
import { ConnectorHttpCache } from "./http-cache.ts";
import type { ConnectorHttpShape } from "./http.ts";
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
} from "./session-state.ts";

export type RevalidateConnectorArg = ConnectorConnectedSnapshot | null;

type CredentialOrigin = "fragment" | "stored" | "manual";

interface ConnectorCandidate {
  readonly origin: CredentialOrigin;
  readonly credentials: ConnectorCredentials;
}

/**
 * State sink supplied by the platform adapter. The core session service owns
 * sequencing, retry candidacy, and validation, while the web adapter mirrors
 * published state into its reactive store.
 */
export interface ConnectorSessionSink {
  readonly getState: () => ConnectorState;
  readonly setState: (state: ConnectorState) => void;
  readonly setHealthState: (state: ConnectorHealthState) => void;
}

export interface ConnectorSessionOptions {
  readonly timeout?: Duration.Input;
  readonly fetch?: typeof globalThis.fetch;
}

export interface ConnectorSessionShape {
  readonly requestDescriptor: (
    credentials: ConnectorCredentials,
  ) => Effect.Effect<ConnectorDescriptor, ConnectorClientError>;
  readonly activeHttp: () => Effect.Effect<
    ConnectorHttpShape,
    ConnectorClientError
  >;
  readonly initialize: (
    sink: ConnectorSessionSink,
  ) => Effect.Effect<ConnectorState | undefined>;
  readonly authenticate: (
    credentials: ConnectorCredentials,
    sink: ConnectorSessionSink,
  ) => Effect.Effect<void>;
  readonly revalidate: (
    previous: RevalidateConnectorArg,
    sink: ConnectorSessionSink,
  ) => Effect.Effect<void>;
  readonly monitor: (
    snapshot: ConnectorConnectedSnapshot,
    sink: ConnectorSessionSink,
  ) => Effect.Effect<void>;
  readonly disconnect: (sink: ConnectorSessionSink) => Effect.Effect<void>;
  readonly probeHealth: (
    port: number,
    sink: ConnectorSessionSink,
  ) => Effect.Effect<void>;
}

export class ConnectorSession extends Context.Service<
  ConnectorSession,
  ConnectorSessionShape
>()("opencode-bazook/client-runtime/ConnectorSession") {}

export const layerConnectorSession = (
  options: ConnectorSessionOptions = {},
): Layer.Layer<
  ConnectorSession,
  never,
  ConnectorConnection | ConnectorHttpCache | ConnectorHealth
> =>
  Layer.effect(
    ConnectorSession,
    Effect.gen(function* () {
      const connection = yield* ConnectorConnection;
      const httpCache = yield* ConnectorHttpCache;
      const health = yield* ConnectorHealth;

      const connectorHttpFor = Effect.fn("ConnectorSession.connectorHttpFor")(
        function* (credentials: ConnectorCredentials) {
          return yield* httpCache.get({
            baseUrl: connectorBaseUrl(credentials.port),
            token: credentials.token,
            timeout: options.timeout,
            fetch: options.fetch,
          });
        },
      );

      const requestDescriptor: ConnectorSessionShape["requestDescriptor"] =
        Effect.fn("ConnectorSession.requestDescriptor")(function* (
          credentials: ConnectorCredentials,
        ) {
          const http = yield* connectorHttpFor(credentials);
          return yield* http.describe();
        });

      const activeHttp: ConnectorSessionShape["activeHttp"] = Effect.fn(
        "ConnectorSession.activeHttp",
      )(function* () {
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

      let latestOperation = 0;
      let activeExplicitOperation: number | undefined;
      const beginExplicitOperation = () => {
        const operation = ++latestOperation;
        activeExplicitOperation = operation;
        return operation;
      };
      const beginRevalidateOperation = (): number | undefined => {
        // Background retries (the auto-retry timer and Retry now/Check actions
        // share this path) must not supersede an in-flight explicit
        // initialize, manual authentication, or disconnect.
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

      const validateCredentials = Effect.fn(
        "ConnectorSession.validateCredentials",
      )(function* (
        operation: number,
        credentials: ConnectorCredentials,
        origin: CredentialOrigin,
        previous?: ConnectorConnectedSnapshot,
      ) {
        const result = yield* Effect.result(requestDescriptor(credentials));
        // A newer initialize, authenticate, revalidate, or disconnect
        // supersedes this operation. Stale completions must not publish state,
        // save credentials, clear a newer session, or invalidate its cache.
        if (!isCurrentOperation(operation)) {
          return undefined;
        }
        if (Result.isSuccess(result)) {
          if (origin === "fragment" || origin === "manual") {
            // Candidate credentials stay in memory until the connector
            // confirms them. The validation and storage schema agree, so a
            // save failure here is an invariant violation, not a user error.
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
        // verified session. Only a stored session that the connector rejects
        // with 401 is cleared; fragment and manual 401 keep the prior session.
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
      // connector confirms them. Retry revalidates this pending candidate
      // instead of falling back to sessionStorage, which still holds only
      // verified sessions.
      let pendingCandidate: ConnectorCandidate | undefined;

      const attemptCandidate = Effect.fn("ConnectorSession.attemptCandidate")(
        function* (
          operation: number,
          candidate: ConnectorCandidate,
          previous?: ConnectorConnectedSnapshot,
        ) {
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
        },
      );

      const initialize: ConnectorSessionShape["initialize"] = Effect.fn(
        "ConnectorSession.initialize",
      )(function* (sink: ConnectorSessionSink) {
        const operation = beginExplicitOperation();
        pendingCandidate = undefined;
        sink.setState({ status: "initializing" });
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
          // An invalid handoff fragment is an explicit connect attempt; clear
          // any previously stored session so the next reload cannot silently
          // reconnect with stale credentials.
          yield* connection.clear();
          notice = fragmentErrorNotice(fragment.failure.reason);
        }

        if (candidate === undefined) {
          yield* httpCache.invalidate();
          const next: ConnectorState =
            notice === undefined
              ? { status: "disconnected" }
              : { status: "disconnected", notice };
          sink.setState(next);
          finishExplicitOperation(operation);
          return next;
        }

        sink.setState({
          status: "connecting",
          port: candidate.credentials.port,
        });
        const next = yield* attemptCandidate(operation, candidate);
        if (next === undefined) {
          finishExplicitOperation(operation);
          return undefined;
        }
        sink.setState(next);
        finishExplicitOperation(operation);
        return next;
      });

      const authenticate: ConnectorSessionShape["authenticate"] = Effect.fn(
        "ConnectorSession.authenticate",
      )(function* (
        credentials: ConnectorCredentials,
        sink: ConnectorSessionSink,
      ) {
        const operation = beginExplicitOperation();
        const previous = connectorConnectedSnapshot(sink.getState());
        sink.setState({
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
          sink.setState(next);
        }
        finishExplicitOperation(operation);
      });

      let latestHealthProbe = 0;
      const probeHealth: ConnectorSessionShape["probeHealth"] = Effect.fn(
        "ConnectorSession.probeHealth",
      )(function* (port: number, sink: ConnectorSessionSink) {
        const probe = ++latestHealthProbe;
        if (!isValidConnectorPort(port)) {
          sink.setHealthState({ status: "invalid-port", port });
          return;
        }
        sink.setHealthState({ status: "checking", port });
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
          sink.setHealthState({ status: "detected", port });
          return;
        }
        sink.setHealthState(
          describeConnectorHealthFailure(result.failure, port),
        );
      });

      const revalidateStored = Effect.fn("ConnectorSession.revalidateStored")(
        function* (
          previous: RevalidateConnectorArg,
          background: boolean,
          sink: ConnectorSessionSink,
        ) {
          const operation = beginRevalidateOperation();
          if (operation === undefined) {
            return;
          }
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
              if (!background || sink.getState().status === "connected") {
                sink.setState({ status: "disconnected" });
              }
              return;
            }
            candidate = { origin: "stored", credentials: stored.value };
          }
          if (!isCurrentOperation(operation)) {
            return;
          }
          const snapshot =
            previous ?? connectorConnectedSnapshot(sink.getState());

          if (!background) {
            sink.setState({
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
            const current = sink.getState();
            if (
              current.status !== "connected" ||
              current.port !== candidate.credentials.port
            ) {
              return;
            }
          }
          sink.setState(next);
        },
      );

      const revalidate: ConnectorSessionShape["revalidate"] = Effect.fn(
        "ConnectorSession.revalidate",
      )(function* (
        previous: RevalidateConnectorArg,
        sink: ConnectorSessionSink,
      ) {
        yield* revalidateStored(previous, false, sink);
      });

      const monitor: ConnectorSessionShape["monitor"] = Effect.fn(
        "ConnectorSession.monitor",
      )(function* (
        snapshot: ConnectorConnectedSnapshot,
        sink: ConnectorSessionSink,
      ) {
        yield* revalidateStored(snapshot, true, sink);
      });

      const disconnect: ConnectorSessionShape["disconnect"] = Effect.fn(
        "ConnectorSession.disconnect",
      )(function* (sink: ConnectorSessionSink) {
        const operation = beginExplicitOperation();
        pendingCandidate = undefined;
        yield* connection.clear();
        yield* httpCache.invalidate();
        if (!isCurrentOperation(operation)) {
          finishExplicitOperation(operation);
          return;
        }
        sink.setState({ status: "disconnected" });
        finishExplicitOperation(operation);
      });

      return {
        requestDescriptor,
        activeHttp,
        initialize,
        authenticate,
        revalidate,
        monitor,
        disconnect,
        probeHealth,
      };
    }),
  );
