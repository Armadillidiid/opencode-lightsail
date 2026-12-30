import { Context, Schema } from "effect";
import { HttpServerRespondable, HttpServerResponse } from "effect/http";
import { HttpApiMiddleware, HttpApiSecurity } from "effect/http-api";

export const ConnectorUnauthorizedReason = Schema.Literals([
  "missing_credential",
  "invalid_credential",
]).annotate({ identifier: "Connector.UnauthorizedReason" });
export type ConnectorUnauthorizedReason =
  typeof ConnectorUnauthorizedReason.Type;

export const ConnectorForbiddenReason = Schema.Literals([
  "host_not_allowed",
  "origin_not_allowed",
  "request_site_not_allowed",
]).annotate({ identifier: "Connector.ForbiddenReason" });
export type ConnectorForbiddenReason = typeof ConnectorForbiddenReason.Type;

export class ConnectorUnauthorized extends Schema.TaggedError<ConnectorUnauthorized>()(
  "ConnectorUnauthorized",
  {
    message: Schema.String,
    reason: ConnectorUnauthorizedReason,
  },
  { httpApiStatus: 401 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(ConnectorUnauthorized)(this, {
      status: 401,
    });
  }
}

export class ConnectorForbidden extends Schema.TaggedError<ConnectorForbidden>()(
  "ConnectorForbidden",
  {
    message: Schema.String,
    reason: ConnectorForbiddenReason,
  },
  { httpApiStatus: 403 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(ConnectorForbidden)(this, {
      status: 403,
    });
  }
}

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
