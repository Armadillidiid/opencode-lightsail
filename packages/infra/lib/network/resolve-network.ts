import type { ExposureMode } from "../config/types.ts";
import {
  createInstanceTypeOfferingCache,
  createNatGatewaySubnetLookup,
  describeExplicitSubnet,
  describeRouteTablesForVpc,
  describeSubnetsForVpc,
  resolveVpc,
  type Ec2ClientLike,
} from "./ec2-access.ts";
import {
  classifySubnetCandidate,
  readSubnetIdentity,
  validateCandidate,
  type ClassifiedSubnetCandidate,
  type ResolvedNetwork,
} from "./network-policy.ts";
import type { EgressKind } from "./route-table.ts";

export {
  type Ec2ClientLike,
  type Ec2Command,
  type Ec2Response,
} from "./ec2-access.ts";
export type { EgressKind } from "./route-table.ts";
export type { ResolvedNetwork } from "./network-policy.ts";

export interface ResolveNetworkInput {
  readonly region: string;
  readonly subnetId?: string;
  readonly instanceType: string;
  readonly exposure: ExposureMode;
}

export interface ResolveNetworkDeps {
  readonly client: Ec2ClientLike;
}

const normalizeRegion = (region: string): string => {
  const trimmed = region.trim();
  if (trimmed.length === 0) {
    throw new Error('EC2 network resolution requires a non-empty "region"');
  }
  return trimmed;
};

const egressRank = (kind: EgressKind): number => (kind === "igw" ? 0 : 1);

const compareCandidates = (
  left: ClassifiedSubnetCandidate,
  right: ClassifiedSubnetCandidate,
): number =>
  egressRank(left.route.kind) - egressRank(right.route.kind) ||
  left.subnetId.localeCompare(right.subnetId);

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Resolves an existing IPv4 subnet in the target region.
 *
 * Selection order: explicit subnetId, then the region's default VPC, then the
 * region's only VPC. Fails clearly for zero or ambiguous VPCs without subnetId.
 * Validates that the subnet exists and is available, has an active IPv4
 * 0.0.0.0/0 route to an internet gateway or NAT gateway, its Availability Zone
 * offers instanceType, and its egress is compatible with the configured
 * exposure. Effective per-subnet Block Public Access state blocks IGW
 * candidates only in block-ingress or block-bidirectional mode; NAT candidates
 * are blocked only when the NAT gateway's subnet is block-bidirectional, and
 * any failure to resolve the NAT gateway or its subnet's BPA state is treated
 * as not cut off. Missing state is treated as not blocked. IGW candidates are
 * preferred over NAT candidates
 * with subnet ID as the deterministic tie-break. Creates no VPC/subnet/IGW/NAT
 * resources.
 */
export const resolveNetwork = async (
  input: ResolveNetworkInput,
  deps: ResolveNetworkDeps,
): Promise<ResolvedNetwork> => {
  const region = normalizeRegion(input.region);
  const { client } = deps;

  if (input.subnetId !== undefined) {
    const subnet = await describeExplicitSubnet(client, region, input.subnetId);
    const identity = readSubnetIdentity(subnet, region);
    const routeTables = await describeRouteTablesForVpc(client, identity.vpcId);
    const candidate = classifySubnetCandidate(
      identity,
      routeTables,
      input.exposure,
    );
    return validateCandidate(candidate, input.instanceType, {
      natGatewaySubnet: createNatGatewaySubnetLookup(client, [subnet]),
      instanceTypeOffered: createInstanceTypeOfferingCache(
        client,
        input.instanceType,
      ),
    });
  }

  const vpc = await resolveVpc(client, region);
  const vpcId = vpc.VpcId;
  if (vpcId === undefined) {
    throw new Error(`VPC in region "${region}" is missing VpcId`);
  }
  const subnets = (await describeSubnetsForVpc(client, vpcId)).filter(
    (subnet) => subnet.VpcId === undefined || subnet.VpcId === vpcId,
  );
  if (subnets.length === 0) {
    throw new Error(
      `No subnets found in VPC "${vpcId}" in region "${region}"; specify "subnetId" to select an existing subnet`,
    );
  }
  const routeTables = await describeRouteTablesForVpc(client, vpcId);
  const failures: string[] = [];
  const sortedSubnets = [...subnets].sort((a, b) =>
    (a.SubnetId ?? "").localeCompare(b.SubnetId ?? ""),
  );
  const candidates: ClassifiedSubnetCandidate[] = [];
  for (const subnet of sortedSubnets) {
    try {
      const identity = readSubnetIdentity(subnet, region);
      candidates.push(
        classifySubnetCandidate(identity, routeTables, input.exposure),
      );
    } catch (error) {
      failures.push(errorMessage(error));
    }
  }
  candidates.sort(compareCandidates);
  const natGatewaySubnet = createNatGatewaySubnetLookup(client, subnets);
  const instanceTypeOffered = createInstanceTypeOfferingCache(
    client,
    input.instanceType,
  );
  for (const candidate of candidates) {
    try {
      return await validateCandidate(candidate, input.instanceType, {
        natGatewaySubnet,
        instanceTypeOffered,
      });
    } catch (error) {
      failures.push(errorMessage(error));
    }
  }
  const label =
    input.exposure === "caddy"
      ? "No usable internet-gateway subnet found"
      : "No usable subnet found";
  throw new Error(
    `${label} in VPC "${vpcId}" in region "${region}":\n${failures
      .map((failure) => `- ${failure}`)
      .join("\n")}`,
  );
};
