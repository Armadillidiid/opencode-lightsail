import { NodeHttpServer } from "@effect/platform-node";
import { Effect, Layer, Redacted, type FileSystem, type Path } from "effect";
import {
  type Etag,
  type HttpPlatform,
  HttpRouter,
  type HttpServerError,
} from "effect/http";
import { HttpApiBuilder, HttpApiSchema } from "effect/http-api";
import { createServer } from "node:http";
import {
  Api,
  ConnectorPrincipal,
  type AwsIdentity as AwsIdentityPayload,
  type ConnectorConflict,
  type ConnectorDescriptor,
  type ConnectorInvalidRequest,
  type ConnectorNotFound,
  type ConnectorPasswordRevealUnavailable,
  type DeploymentCreated,
  type DeploymentSnapshot,
  type DeploymentSummary,
  type RevealDeploymentPasswordSuccess,
} from "@opencode-bazook/contracts";
import { ConnectorVersion } from "./version.ts";
import { ConnectorAuthLive } from "./auth/middleware.ts";
import { ConnectorToken } from "./auth/token.ts";
import { AwsIdentity, type AwsIdentityService } from "./aws/identity.ts";
import { CdkToolkitLive } from "./deployments/cdk-toolkit.ts";
import {
  DeploymentService,
  DeploymentServiceLive,
} from "./deployments/service.ts";
import { SsmSecretsLive } from "./deployments/ssm.ts";
import { ConnectorConfig, type ConnectorConfigService } from "./config.ts";
import {
  toConnectorCreateDeploymentError,
  toConnectorDeleteDeploymentError,
  toConnectorNotFound,
  toConnectorRevealDeploymentPasswordError,
} from "./http/errors.ts";
import { schemaErrorLayer } from "./http/failed-request.ts";
import {
  HeaderRedactionLive,
  RedactedLoggerLive,
  UrlRedactionLive,
} from "./http/logging.ts";
import { nodeRawRequestTarget } from "./http/request-target-adapters.ts";
import type { RawRequestTargetReader } from "./http/request-target.ts";
import {
  makeConnectorSecurityLayer,
  makeConnectorSecurityPolicy,
} from "./http/security.ts";

export const ConnectorName = "opencode-bazook";
export { ConnectorVersion };

export const SystemLive = HttpApiBuilder.group(Api, "system", (handlers) =>
  handlers.handleAll({
    health: () => Effect.succeed({ status: "ok" as const }),
  }),
).pipe(Layer.provide(schemaErrorLayer));

export const ConnectorHandlers = HttpApiBuilder.group(
  Api,
  "connector",
  (handlers) =>
    handlers.handleAll({
      describe: Effect.fn("ConnectorHandlers.describe")(
        function* (): Effect.fn.Return<
          ConnectorDescriptor,
          never,
          ConnectorPrincipal
        > {
          yield* ConnectorPrincipal;
          return {
            name: ConnectorName,
            version: ConnectorVersion,
          };
        },
      ),
      awsIdentity: Effect.fn("ConnectorHandlers.awsIdentity")(
        function* (): Effect.fn.Return<
          AwsIdentityPayload,
          never,
          ConnectorPrincipal | AwsIdentity
        > {
          yield* ConnectorPrincipal;
          return yield* AwsIdentity;
        },
      ),
      createDeployment: Effect.fn("ConnectorHandlers.createDeployment")(
        function* ({
          payload,
        }): Effect.fn.Return<
          DeploymentCreated,
          ConnectorInvalidRequest | ConnectorConflict,
          ConnectorPrincipal | AwsIdentity | DeploymentService
        > {
          yield* ConnectorPrincipal;
          const identity = yield* AwsIdentity;
          const deployments = yield* DeploymentService;
          return yield* deployments
            .create(payload, identity)
            .pipe(Effect.mapError(toConnectorCreateDeploymentError));
        },
      ),
      listDeployments: Effect.fn("ConnectorHandlers.listDeployments")(
        function* (): Effect.fn.Return<
          Array<DeploymentSummary>,
          never,
          ConnectorPrincipal | DeploymentService
        > {
          yield* ConnectorPrincipal;
          const deployments = yield* DeploymentService;
          return yield* deployments.list();
        },
      ),
      deleteDeployment: Effect.fn("ConnectorHandlers.deleteDeployment")(
        function* ({
          params,
        }): Effect.fn.Return<
          DeploymentSnapshot,
          ConnectorNotFound | ConnectorConflict,
          ConnectorPrincipal | DeploymentService
        > {
          yield* ConnectorPrincipal;
          const deployments = yield* DeploymentService;
          return yield* deployments
            .delete(params.id)
            .pipe(Effect.mapError(toConnectorDeleteDeploymentError));
        },
      ),
      getDeployment: Effect.fn("ConnectorHandlers.getDeployment")(function* ({
        params,
        query,
      }): Effect.fn.Return<
        DeploymentSnapshot,
        ConnectorInvalidRequest | ConnectorNotFound,
        ConnectorPrincipal | DeploymentService
      > {
        yield* ConnectorPrincipal;
        const deployments = yield* DeploymentService;
        return yield* deployments
          .get(params.id, {
            ...(query.afterSeq === undefined
              ? {}
              : { afterSeq: query.afterSeq }),
          })
          .pipe(Effect.mapError(toConnectorNotFound));
      }),
      revealDeploymentPassword: Effect.fn(
        "ConnectorHandlers.revealDeploymentPassword",
      )(function* ({
        params,
      }): Effect.fn.Return<
        RevealDeploymentPasswordSuccess,
        ConnectorNotFound | ConnectorPasswordRevealUnavailable,
        ConnectorPrincipal | DeploymentService
      > {
        yield* ConnectorPrincipal;
        const deployments = yield* DeploymentService;
        const body = yield* deployments
          .revealPassword(params.id)
          .pipe(Effect.mapError(toConnectorRevealDeploymentPasswordError));
        return HttpApiSchema.withHeaders({
          body,
          headers: { "cache-control": "no-store" },
        });
      }),
    }),
);

export const ConnectorApiLive = ConnectorHandlers.pipe(
  Layer.provide(schemaErrorLayer),
  Layer.provideMerge(ConnectorAuthLive),
);

export const ApiLive = HttpApiBuilder.layer(Api).pipe(
  Layer.provide([SystemLive, ConnectorApiLive]),
);

const makeSecurityLive = (
  rawRequestTarget: RawRequestTargetReader,
): Layer.Layer<never, never, ConnectorConfig | HttpRouter.HttpRouter> =>
  Layer.unwrap(
    Effect.map(ConnectorConfig, (config) =>
      makeConnectorSecurityLayer(
        makeConnectorSecurityPolicy({
          host: config.host,
          port: config.port,
          allowedOrigins: config.allowedOrigins,
        }),
        rawRequestTarget,
      ),
    ),
  );

export const SecurityLive = makeSecurityLive(nodeRawRequestTarget);

const makeAppLive = (rawRequestTarget: RawRequestTargetReader) =>
  Layer.mergeAll(
    ApiLive,
    makeSecurityLive(rawRequestTarget),
    UrlRedactionLive,
    HeaderRedactionLive,
    RedactedLoggerLive,
  );

export const AppLive = makeAppLive(nodeRawRequestTarget);

export interface AppLayerOptions {
  readonly token: string | Redacted.Redacted<string>;
  readonly config: ConnectorConfigService;
  readonly identity: AwsIdentityService;
  /**
   * Replaceable DeploymentService layer. Defaults to the production
   * DeploymentService backed by the CDK Toolkit and SSM Secrets adapters.
   */
  readonly deploymentService?: Layer.Layer<DeploymentService>;
  /**
   * Request-target reader used by the global security middleware. Production
   * defaults to the Node raw request target; in-process web handlers use
   * webRawRequestTarget.
   */
  readonly rawRequestTarget?: RawRequestTargetReader;
}

export type AppLayer = Layer.Layer<
  never,
  never,
  | Etag.Generator
  | FileSystem.FileSystem
  | HttpPlatform.HttpPlatform
  | HttpRouter.HttpRouter
  | Path.Path
>;

/**
 * Compose the connector HTTP app with explicit token, config, identity, and
 * replaceable DeploymentService layers. Production supplies the default
 * DeploymentService stack; tests inject deterministic service layers.
 */
export const makeAppLayer = ({
  token,
  config,
  identity,
  deploymentService = DeploymentServiceLive.pipe(
    Layer.provide(Layer.mergeAll(CdkToolkitLive, SsmSecretsLive)),
  ),
  rawRequestTarget = nodeRawRequestTarget,
}: AppLayerOptions): AppLayer =>
  makeAppLive(rawRequestTarget).pipe(
    HttpRouter.provideRequest(
      Layer.mergeAll(AwsIdentity.layerOf(identity), deploymentService),
    ),
    Layer.provide(ConnectorToken.layerOf(token)),
    Layer.provide(Layer.succeed(ConnectorConfig, config)),
  );

/** Serve the API on the already-resolved connector config. */
export const makeServerLiveForToken = (
  token: string | Redacted.Redacted<string>,
  config: ConnectorConfigService,
  identity: AwsIdentityService,
): Layer.Layer<never, HttpServerError.ServeError, never> =>
  HttpRouter.serve(makeAppLayer({ token, config, identity }), {
    disableLogger: true,
  }).pipe(
    Layer.provide(
      NodeHttpServer.layer(createServer, {
        host: config.host,
        port: config.port,
      }),
    ),
  );
