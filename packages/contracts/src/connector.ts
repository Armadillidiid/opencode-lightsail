import { Schema } from "effect";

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
