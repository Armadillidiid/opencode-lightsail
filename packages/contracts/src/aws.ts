import { Schema } from "effect";

export interface AwsIdentity extends Schema.Schema.Type<typeof AwsIdentity> {}
export const AwsIdentity = Schema.Struct({
  profile: Schema.NullOr(Schema.String),
  account: Schema.String,
  arn: Schema.String,
  defaultRegion: Schema.String,
}).annotate({ identifier: "Connector.AwsIdentity" });
