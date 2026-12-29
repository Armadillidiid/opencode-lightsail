import { Schema } from "effect";
import { HttpApiMiddleware } from "effect/http-api";
import { PasswordRevealUnavailableReason } from "./deployment.ts";

export class ConnectorInvalidRequest extends Schema.TaggedError<ConnectorInvalidRequest>()(
  "ConnectorInvalidRequest",
  {
    message: Schema.String,
    kind: Schema.optional(Schema.String),
  },
  { httpApiStatus: 400 },
) {}

export class ConnectorNotFound extends Schema.TaggedError<ConnectorNotFound>()(
  "ConnectorNotFound",
  {
    message: Schema.String,
    kind: Schema.optional(Schema.String),
  },
  { httpApiStatus: 404 },
) {}

export const ConnectorConflictKind = Schema.Literals([
  "active_deployment",
  "active_deletion",
  "active_operation",
  "deletion_in_progress",
  "already_deleted",
]).annotate({ identifier: "Connector.ConnectorConflictKind" });
export type ConnectorConflictKind = typeof ConnectorConflictKind.Type;

export const isConnectorConflictKind = (
  value: unknown,
): value is ConnectorConflictKind => Schema.is(ConnectorConflictKind)(value);

/**
 * Known conflict kinds are typed, while unknown values remain decodable so
 * both ends stay wire-compatible across connector versions.
 */
const ConnectorConflictKindWire = Schema.Union([
  ConnectorConflictKind,
  Schema.String,
]);

export class ConnectorConflict extends Schema.TaggedError<ConnectorConflict>()(
  "ConnectorConflict",
  {
    message: Schema.String,
    kind: Schema.optional(ConnectorConflictKindWire),
  },
  { httpApiStatus: 409 },
) {}

export class ConnectorPasswordRevealUnavailable extends Schema.TaggedError<ConnectorPasswordRevealUnavailable>()(
  "ConnectorPasswordRevealUnavailable",
  {
    message: Schema.String,
    reason: PasswordRevealUnavailableReason,
  },
  { httpApiStatus: 409 },
) {}

export class ConnectorInternalError extends Schema.TaggedError<ConnectorInternalError>()(
  "ConnectorInternalError",
  {
    message: Schema.String,
    ref: Schema.String,
  },
  { httpApiStatus: 500 },
) {}

export class ConnectorSchemaError extends HttpApiMiddleware.Service<ConnectorSchemaError>()(
  "opencode-bazook/connector/SchemaError",
  { error: ConnectorInvalidRequest },
) {}
