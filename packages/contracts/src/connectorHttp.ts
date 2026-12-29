import { Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";
import {
  ConnectorAuth,
  ConnectorForbidden,
  ConnectorUnauthorized,
} from "./auth.ts";
import { AwsIdentity } from "./aws.ts";
import {
  DeploymentCreated,
  DeploymentPasswordRevealResponse,
  DeploymentQuery,
  DeploymentRequest,
  DeploymentSnapshot,
  DeploymentSummary,
} from "./deployment.ts";
import {
  ConnectorConflict,
  ConnectorInvalidRequest,
  ConnectorNotFound,
  ConnectorPasswordRevealUnavailable,
  ConnectorSchemaError,
} from "./errors.ts";

export interface Health extends Schema.Schema.Type<typeof Health> {}
export const Health = Schema.Struct({
  status: Schema.Literal("ok"),
}).annotate({ identifier: "Connector.Health" });

export interface ConnectorDescriptor extends Schema.Schema.Type<
  typeof ConnectorDescriptor
> {}
export const ConnectorDescriptor = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
}).annotate({ identifier: "Connector.Descriptor" });

export const SystemApi = HttpApiGroup.make("system", { topLevel: true }).add(
  HttpApiEndpoint.get("health", "/health", {
    success: Health,
  }),
);

export const RevealDeploymentPasswordSuccess = HttpApiSchema.WithHeaders(
  DeploymentPasswordRevealResponse,
  {
    "cache-control": Schema.Literal("no-store"),
  },
);
export interface RevealDeploymentPasswordSuccess extends Schema.Schema.Type<
  typeof RevealDeploymentPasswordSuccess
> {}

export const ConnectorApiGroup = HttpApiGroup.make("connector")
  .add(
    HttpApiEndpoint.get("describe", "/connector", {
      success: ConnectorDescriptor,
      error: [ConnectorUnauthorized, ConnectorForbidden],
    }),
  )
  .add(
    HttpApiEndpoint.get("awsIdentity", "/aws/identity", {
      success: AwsIdentity,
      error: [ConnectorUnauthorized, ConnectorForbidden],
    }),
  )
  .add(
    HttpApiEndpoint.post("createDeployment", "/deployments", {
      payload: DeploymentRequest,
      success: DeploymentCreated.pipe(HttpApiSchema.status(202)),
      error: [
        ConnectorUnauthorized,
        ConnectorForbidden,
        ConnectorInvalidRequest,
        ConnectorConflict,
      ],
    }).annotate(HttpApi.PayloadParseOptions, { onExcessProperty: "error" }),
  )
  .add(
    HttpApiEndpoint.get("listDeployments", "/deployments", {
      success: Schema.Array(DeploymentSummary),
      error: [ConnectorUnauthorized, ConnectorForbidden],
    }),
  )
  .add(
    HttpApiEndpoint.get("getDeployment", "/deployments/:id", {
      params: { id: Schema.String },
      query: DeploymentQuery,
      success: DeploymentSnapshot,
      error: [
        ConnectorUnauthorized,
        ConnectorForbidden,
        ConnectorInvalidRequest,
        ConnectorNotFound,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.delete("deleteDeployment", "/deployments/:id", {
      params: { id: Schema.String },
      success: DeploymentSnapshot.pipe(HttpApiSchema.status(202)),
      error: [
        ConnectorUnauthorized,
        ConnectorForbidden,
        ConnectorNotFound,
        ConnectorConflict,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.post(
      "revealDeploymentPassword",
      "/deployments/:id/password/reveal",
      {
        params: { id: Schema.String },
        success: RevealDeploymentPasswordSuccess,
        error: [
          ConnectorUnauthorized,
          ConnectorForbidden,
          ConnectorNotFound,
          ConnectorPasswordRevealUnavailable,
        ],
      },
    ),
  )
  .middleware(ConnectorAuth);

export const Api = HttpApi.make("connector")
  .add(SystemApi)
  .add(ConnectorApiGroup)
  .middleware(ConnectorSchemaError);

export const ConnectorApi = Api;
