import { Schema } from "effect";
import { HttpApiMiddleware } from "effect/http-api";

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

export class ConnectorConflict extends Schema.TaggedError<ConnectorConflict>()(
  "ConnectorConflict",
  {
    message: Schema.String,
    kind: Schema.optional(Schema.String),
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
