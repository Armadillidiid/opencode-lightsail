import {
  DescribeInstanceTypeOfferingsCommand,
  DescribeNatGatewaysCommand,
  DescribeRouteTablesCommand,
  DescribeSubnetsCommand,
  DescribeVpcsCommand,
  type InstanceTypeOffering,
  type NatGateway,
  type RouteTable,
  type Subnet,
  type Vpc,
} from "@aws-sdk/client-ec2";
import type { NatGatewaySubnetLookup, SubnetRecord } from "./network-policy.ts";
import type { RouteTableRecord } from "./route-table.ts";

/** EC2 commands sent by the existing-network resolver. */
export type Ec2Command =
  | DescribeVpcsCommand
  | DescribeSubnetsCommand
  | DescribeRouteTablesCommand
  | DescribeInstanceTypeOfferingsCommand
  | DescribeNatGatewaysCommand;

/** The subset of EC2 responses the resolver reads. */
export interface Ec2Response {
  readonly Vpcs?: readonly Vpc[] | undefined;
  readonly Subnets?: readonly Subnet[] | undefined;
  readonly RouteTables?: readonly RouteTable[] | undefined;
  readonly InstanceTypeOfferings?: readonly InstanceTypeOffering[] | undefined;
  readonly NatGateways?: readonly NatGateway[] | undefined;
  readonly NextToken?: string | undefined;
}

/** Minimal injectable EC2 client contract used by tests and callers. */
export interface Ec2ClientLike {
  send(command: Ec2Command): Promise<Ec2Response>;
}

export interface VpcRecord {
  readonly VpcId?: string | undefined;
  readonly IsDefault?: boolean | undefined;
}

export const describeExplicitSubnet = async (
  client: Ec2ClientLike,
  region: string,
  subnetId: string,
): Promise<SubnetRecord> => {
  const response = await client.send(
    new DescribeSubnetsCommand({ SubnetIds: [subnetId] }),
  );
  const subnet = (response.Subnets ?? []).find(
    (candidate) => candidate.SubnetId === subnetId,
  );
  if (subnet === undefined) {
    throw new Error(`Subnet "${subnetId}" was not found in region "${region}"`);
  }
  return subnet;
};

export const describeSubnetsForVpc = async (
  client: Ec2ClientLike,
  vpcId: string,
): Promise<readonly SubnetRecord[]> => {
  const response = await client.send(
    new DescribeSubnetsCommand({
      Filters: [{ Name: "vpc-id", Values: [vpcId] }],
    }),
  );
  return response.Subnets ?? [];
};

export const describeRouteTablesForVpc = async (
  client: Ec2ClientLike,
  vpcId: string,
): Promise<readonly RouteTableRecord[]> => {
  const response = await client.send(
    new DescribeRouteTablesCommand({
      Filters: [{ Name: "vpc-id", Values: [vpcId] }],
    }),
  );
  return response.RouteTables ?? [];
};

export const resolveVpc = async (
  client: Ec2ClientLike,
  region: string,
): Promise<VpcRecord> => {
  const response = await client.send(new DescribeVpcsCommand({}));
  const vpcs = response.Vpcs ?? [];
  if (vpcs.length === 0) {
    throw new Error(
      `No VPC found in region "${region}"; specify "subnetId" to select an existing subnet`,
    );
  }
  const defaultVpcs = vpcs.filter((vpc) => vpc.IsDefault === true);
  if (defaultVpcs.length > 0) {
    const defaultVpc = defaultVpcs[0];
    if (defaultVpc.VpcId === undefined) {
      throw new Error(`Default VPC in region "${region}" is missing VpcId`);
    }
    return defaultVpc;
  }
  if (vpcs.length > 1) {
    const ids = vpcs
      .map((vpc) => vpc.VpcId ?? "unknown")
      .sort()
      .join(", ");
    throw new Error(
      `Multiple VPCs found in region "${region}" (${ids}) and no default VPC; specify "subnetId" to select an existing subnet`,
    );
  }
  const onlyVpc = vpcs[0];
  if (onlyVpc.VpcId === undefined) {
    throw new Error(`VPC in region "${region}" is missing VpcId`);
  }
  return onlyVpc;
};

/**
 * Creates a cached lookup for the subnet hosting a NAT gateway. Unknown or
 * denied lookups resolve to undefined so callers treat the BPA state as not cut
 * off.
 */
export const createNatGatewaySubnetLookup = (
  client: Ec2ClientLike,
  subnets: readonly SubnetRecord[],
): NatGatewaySubnetLookup => {
  const subnetsById = new Map<string, SubnetRecord>();
  for (const subnet of subnets) {
    if (subnet.SubnetId !== undefined) {
      subnetsById.set(subnet.SubnetId, subnet);
    }
  }
  const gatewaySubnetsById = new Map<string, SubnetRecord | null>();

  return {
    lookupSubnet: async (
      natGatewayId: string,
    ): Promise<SubnetRecord | undefined> => {
      const cached = gatewaySubnetsById.get(natGatewayId);
      if (cached !== undefined) return cached ?? undefined;

      let gateway: NatGateway | undefined;
      try {
        const response = await client.send(
          new DescribeNatGatewaysCommand({ NatGatewayIds: [natGatewayId] }),
        );
        gateway = (response.NatGateways ?? []).find(
          (candidate) => candidate.NatGatewayId === natGatewayId,
        );
      } catch {
        // Shared-VPC participants or restricted IAM may be denied
        // ec2:DescribeNatGateways. Match KiroCrew's compatibility behavior and
        // treat the unknown NAT cut-off state as not cut off instead of
        // rejecting an otherwise usable private subnet.
        gatewaySubnetsById.set(natGatewayId, null);
        return undefined;
      }
      const gatewaySubnetId = gateway?.SubnetId;
      if (gatewaySubnetId === undefined || gatewaySubnetId.length === 0) {
        gatewaySubnetsById.set(natGatewayId, null);
        return undefined;
      }

      let gatewaySubnet = subnetsById.get(gatewaySubnetId);
      if (gatewaySubnet === undefined) {
        try {
          const response = await client.send(
            new DescribeSubnetsCommand({ SubnetIds: [gatewaySubnetId] }),
          );
          gatewaySubnet = (response.Subnets ?? []).find(
            (candidate) => candidate.SubnetId === gatewaySubnetId,
          );
        } catch {
          // Treat a gateway-subnet lookup failure the same as a denied
          // DescribeNatGateways call: unknown effective state is not cut off.
          gatewaySubnet = undefined;
        }
        if (gatewaySubnet !== undefined) {
          subnetsById.set(gatewaySubnetId, gatewaySubnet);
        }
      }
      gatewaySubnetsById.set(natGatewayId, gatewaySubnet ?? null);
      return gatewaySubnet;
    },
  };
};

export const queryInstanceTypeOffering = async (
  client: Ec2ClientLike,
  availabilityZone: string,
  instanceType: string,
): Promise<boolean> => {
  const response = await client.send(
    new DescribeInstanceTypeOfferingsCommand({
      LocationType: "availability-zone",
      Filters: [
        { Name: "location", Values: [availabilityZone] },
        { Name: "instance-type", Values: [instanceType] },
      ],
    }),
  );
  return (response.InstanceTypeOfferings ?? []).some(
    (offering) =>
      (offering.InstanceType === undefined ||
        offering.InstanceType === instanceType) &&
      (offering.Location === undefined ||
        offering.Location === availabilityZone),
  );
};

export type InstanceTypeOfferedLookup = (
  availabilityZone: string,
) => Promise<boolean>;

/** Creates an Availability Zone keyed cache for instance-type offerings. */
export const createInstanceTypeOfferingCache = (
  client: Ec2ClientLike,
  instanceType: string,
): InstanceTypeOfferedLookup => {
  const cache = new Map<string, boolean>();
  return async (availabilityZone) => {
    let offered = cache.get(availabilityZone);
    if (offered === undefined) {
      offered = await queryInstanceTypeOffering(
        client,
        availabilityZone,
        instanceType,
      );
      cache.set(availabilityZone, offered);
    }
    return offered;
  };
};
