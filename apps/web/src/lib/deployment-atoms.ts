import {
  ConnectorConnection,
  ConnectorHttpCache,
  ConnectorUnauthorized,
  connectorBaseUrl,
} from "@opencode-bazook/client-runtime";
import type { DeploymentRequest } from "@opencode-bazook/contracts";
import { Effect, Option, type Duration } from "effect";
import { Atom } from "effect/reactivity";
import type { ConnectorRuntime } from "#/lib/connector-session.ts";

export interface GetDeploymentArg {
  readonly id: string;
  readonly afterSeq?: number;
}

export interface DeploymentAtomsOptions {
  readonly fetch?: typeof globalThis.fetch;
  readonly timeout?: Duration.Input;
}

/**
 * Deployment-domain request atoms, backed by the shared connector runtime.
 */
export const createDeploymentAtoms = (
  runtime: ConnectorRuntime,
  options: DeploymentAtomsOptions = {},
) => {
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
    const httpCache = yield* ConnectorHttpCache;
    return yield* httpCache.get({
      baseUrl: connectorBaseUrl(stored.value.port),
      token: stored.value.token,
      timeout: options.timeout,
      fetch: options.fetch,
    });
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

  return {
    awsIdentityAtom,
    listDeploymentsAtom,
    createDeploymentAtom,
    getDeploymentAtom,
    deleteDeploymentAtom,
    revealDeploymentPasswordAtom,
  };
};

export type DeploymentAtoms = ReturnType<typeof createDeploymentAtoms>;
