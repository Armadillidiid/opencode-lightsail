import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import {
  ConnectorAuth,
  ConnectorForbidden,
  ConnectorUnauthorized,
} from "./auth.ts";
import { AwsIdentity } from "./aws.ts";
import { ConnectorSchemaError } from "./errors.ts";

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
  .middleware(ConnectorAuth);

export const Api = HttpApi.make("connector")
  .add(SystemApi)
  .add(ConnectorApiGroup)
  .middleware(ConnectorSchemaError);

export const ConnectorApi = Api;
