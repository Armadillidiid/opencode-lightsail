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
import type {
  Ec2ClientLike,
  Ec2Command,
  Ec2Response,
  EgressKind,
} from "../../lib/network/resolve-network.ts";

export interface Ec2Scenario {
  readonly vpcs?: readonly Vpc[];
  readonly subnets?: readonly Subnet[];
  readonly routeTables?: readonly RouteTable[];
  readonly offerings?: readonly InstanceTypeOffering[];
  readonly natGateways?: readonly NatGateway[];
  readonly natGatewayError?: boolean;
  readonly subnetLookupErrorIds?: readonly string[];
}

export interface FakeEc2Client extends Ec2ClientLike {
  readonly commands: Ec2Command[];
}

const commandName = (command: Ec2Command): string => command.constructor.name;

export const createFakeEc2Client = (
  scenario: Ec2Scenario = {},
): FakeEc2Client => {
  const commands: Ec2Command[] = [];
  return {
    commands,
    async send(command: Ec2Command): Promise<Ec2Response> {
      commands.push(command);
      if (command instanceof DescribeVpcsCommand) {
        return { Vpcs: scenario.vpcs ?? [] };
      }
      if (command instanceof DescribeSubnetsCommand) {
        const subnets = scenario.subnets ?? [];
        if (command.input.SubnetIds !== undefined) {
          const ids = command.input.SubnetIds;
          const failedId = (scenario.subnetLookupErrorIds ?? []).find((id) =>
            ids.includes(id),
          );
          if (failedId !== undefined) {
            throw new Error(`Subnet lookup denied for "${failedId}"`);
          }
          return {
            Subnets: subnets.filter(
              (subnet) =>
                subnet.SubnetId !== undefined && ids.includes(subnet.SubnetId),
            ),
          };
        }
        const vpcFilter = (command.input.Filters ?? []).find(
          (filter) => filter.Name === "vpc-id",
        );
        if (vpcFilter?.Values !== undefined && vpcFilter.Values.length > 0) {
          const values = vpcFilter.Values;
          return {
            Subnets: subnets.filter(
              (subnet) =>
                subnet.VpcId !== undefined && values.includes(subnet.VpcId),
            ),
          };
        }
        return { Subnets: subnets };
      }
      if (command instanceof DescribeRouteTablesCommand) {
        const routeTables = scenario.routeTables ?? [];
        const vpcFilter = (command.input.Filters ?? []).find(
          (filter) => filter.Name === "vpc-id",
        );
        if (vpcFilter?.Values !== undefined && vpcFilter.Values.length > 0) {
          const values = vpcFilter.Values;
          return {
            RouteTables: routeTables.filter(
              (table) =>
                table.VpcId !== undefined && values.includes(table.VpcId),
            ),
          };
        }
        return { RouteTables: routeTables };
      }
      if (command instanceof DescribeInstanceTypeOfferingsCommand) {
        return { InstanceTypeOfferings: scenario.offerings ?? [] };
      }
      if (command instanceof DescribeNatGatewaysCommand) {
        if (scenario.natGatewayError === true) {
          throw new Error("UnauthorizedOperation: ec2:DescribeNatGateways");
        }
        const ids = command.input.NatGatewayIds ?? [];
        return {
          NatGateways: (scenario.natGateways ?? []).filter(
            (gateway) =>
              gateway.NatGatewayId !== undefined &&
              ids.includes(gateway.NatGatewayId),
          ),
        };
      }
      throw new Error(
        `Unexpected EC2 command in fake client: ${commandName(command)}`,
      );
    },
  };
};

export interface NetworkScenarioOptions {
  readonly egressKind?: EgressKind;
  readonly vpcId?: string;
  readonly subnetId?: string;
  readonly availabilityZone?: string;
  readonly instanceType?: NonNullable<InstanceTypeOffering["InstanceType"]>;
  readonly igwId?: string;
  readonly natGatewayId?: string;
}

export const networkScenario = ({
  egressKind = "igw",
  vpcId = "vpc-0123456789abcdef0",
  subnetId = "subnet-0123456789abcdef0",
  availabilityZone = "eu-west-2a",
  instanceType = "t3.medium",
  igwId = "igw-0123456789abcdef0",
  natGatewayId = "nat-0123456789abcdef0",
}: NetworkScenarioOptions = {}): Ec2Scenario => ({
  vpcs: [{ VpcId: vpcId, IsDefault: true }],
  subnets: [
    {
      SubnetId: subnetId,
      VpcId: vpcId,
      AvailabilityZone: availabilityZone,
      State: "available",
    },
  ],
  routeTables: [
    {
      RouteTableId: `rtb-${subnetId}`,
      VpcId: vpcId,
      Associations: [{ SubnetId: subnetId, Main: false }],
      Routes: [
        egressKind === "igw"
          ? {
              DestinationCidrBlock: "0.0.0.0/0",
              GatewayId: igwId,
              State: "active",
            }
          : {
              DestinationCidrBlock: "0.0.0.0/0",
              NatGatewayId: natGatewayId,
              State: "active",
            },
      ],
    },
  ],
  offerings: [
    {
      InstanceType: instanceType,
      Location: availabilityZone,
      LocationType: "availability-zone",
    },
  ],
  natGateways: [
    {
      NatGatewayId: natGatewayId,
      SubnetId: subnetId,
    },
  ],
});

export const createNetworkFakeClient = (
  options: NetworkScenarioOptions = {},
): FakeEc2Client => createFakeEc2Client(networkScenario(options));
