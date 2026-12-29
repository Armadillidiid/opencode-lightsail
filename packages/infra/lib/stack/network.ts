import type { ResolvedConfig } from "../config/types.ts";
import {
  resolveNetwork,
  type ResolvedNetwork,
  type ResolveNetworkDeps,
} from "../network/resolve-network.ts";

export {
  resolveNetwork,
  type Ec2ClientLike,
  type Ec2Command,
  type Ec2Response,
  type EgressKind,
  type ResolvedNetwork,
  type ResolveNetworkDeps,
  type ResolveNetworkInput,
} from "../network/resolve-network.ts";

/** Resolves the existing IPv4 subnet for a validated stack config. */
export const resolveStackNetwork = (
  config: Pick<
    ResolvedConfig,
    "region" | "subnetId" | "instanceType" | "exposure"
  >,
  deps: ResolveNetworkDeps,
): Promise<ResolvedNetwork> =>
  resolveNetwork(
    {
      region: config.region,
      subnetId: config.subnetId,
      instanceType: config.instanceType,
      exposure: config.exposure,
    },
    deps,
  );
