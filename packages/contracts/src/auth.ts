import { Context, Schema } from "effect";
import { HttpApiMiddleware, HttpApiSecurity } from "effect/http-api";

export class ConnectorUnauthorized extends Schema.TaggedError<ConnectorUnauthorized>()(
  "ConnectorUnauthorized",
  {
    message: Schema.String,
  },
  { httpApiStatus: 401 },
) {}

export class ConnectorForbidden extends Schema.TaggedError<ConnectorForbidden>()(
  "ConnectorForbidden",
  {
    message: Schema.String,
  },
  { httpApiStatus: 403 },
) {}

export class ConnectorPrincipal extends Context.Service<
  ConnectorPrincipal,
  { readonly scope: "local-browser" }
>()("opencode-bazook/connector/Principal") {}

export class ConnectorAuth extends HttpApiMiddleware.Service<
  ConnectorAuth,
  { provides: ConnectorPrincipal }
>()("opencode-bazook/connector/Auth", {
  requiredForClient: true,
  security: { bearer: HttpApiSecurity.bearer },
  error: [ConnectorUnauthorized, ConnectorForbidden],
}) {}
