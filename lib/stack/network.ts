import type { ResolvedConfig } from "../config/types.ts";
import {
  resolveNetwork,
  type Ec2ClientLike,
  type ResolvedNetwork,
  type ResolveNetworkDeps,
} from "../network/resolve-network.ts";

export {
  resolveNetwork,
  type Ec2ClientLike,
  type Ec2Command,
  type Ec2Response,
  type ResolvedNetwork,
  type ResolveNetworkDeps,
  type ResolveNetworkInput,
} from "../network/resolve-network.ts";

/** Resolves the existing public subnet for a validated stack config. */
export const resolveStackNetwork = (
  config: Pick<ResolvedConfig, "region" | "subnetId" | "instanceType">,
  deps?: ResolveNetworkDeps | Ec2ClientLike,
): Promise<ResolvedNetwork> =>
  resolveNetwork(
    {
      region: config.region,
      subnetId: config.subnetId,
      instanceType: config.instanceType,
    },
    deps,
  );
