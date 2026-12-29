import type { AwsIdentity as AwsIdentityPayload } from "@opencode-bazook/contracts";
import { Context, Layer } from "effect";

export type AwsIdentityService = AwsIdentityPayload;

export class AwsIdentity extends Context.Service<
  AwsIdentity,
  AwsIdentityService
>()("opencode-bazook/server/AwsIdentity") {
  static readonly layerOf = (
    identity: AwsIdentityService,
  ): Layer.Layer<AwsIdentity> => Layer.succeed(AwsIdentity, identity);
}
