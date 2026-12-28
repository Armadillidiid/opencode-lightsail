import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { ConnectorAuth, ConnectorUnauthorized } from "./auth.ts";
import { ConnectorSchemaError } from "./errors.ts";

export const Health = Schema.Struct({
  status: Schema.Literal("ok"),
});

export const ConnectorDescriptor = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
});

export const SystemApi = HttpApiGroup.make("system", { topLevel: true }).add(
  HttpApiEndpoint.get("health", "/health", {
    success: Health,
  }),
);

export const ConnectorApiGroup = HttpApiGroup.make("connector")
  .add(
    HttpApiEndpoint.get("describe", "/connector", {
      success: ConnectorDescriptor,
      error: ConnectorUnauthorized,
    }),
  )
  .middleware(ConnectorAuth);

export const Api = HttpApi.make("connector")
  .add(SystemApi)
  .add(ConnectorApiGroup)
  .middleware(ConnectorSchemaError);

export const ConnectorApi = Api;
