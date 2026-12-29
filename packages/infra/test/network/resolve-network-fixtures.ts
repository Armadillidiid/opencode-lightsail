import {
  DescribeInstanceTypeOfferingsCommand,
  DescribeNatGatewaysCommand,
  DescribeRouteTablesCommand,
  DescribeSubnetsCommand,
  DescribeVpcsCommand,
  type InstanceTypeOffering,
  type NatGateway,
  type Subnet,
  type Route,
  type RouteTable,
  type Vpc,
} from "@aws-sdk/client-ec2";
import type { ExposureMode } from "../../lib/config/types.ts";
import {
  resolveNetwork,
  type Ec2ClientLike,
  type Ec2Command,
  type Ec2Response,
} from "../../lib/network/resolve-network.ts";

export const REGION = "eu-west-2";
export const INSTANCE_TYPE = "t3.medium";
export const VPC_ID = "vpc-0123456789abcdef0";
export const SUBNET_ID = "subnet-0123456789abcdef0";
export const LOW_SUBNET_ID = "subnet-00000000000000000";
export const HIGH_SUBNET_ID = "subnet-0ffffffffffffffff";
export const NAT_SUBNET_ID = "subnet-0aaaaaaaaaaaaaaaa";
export const AZ = "eu-west-2a";
export const IGW_ID = "igw-0123456789abcdef0";
export const NAT_GATEWAY_ID = "nat-0123456789abcdef0";

export type BlockPublicAccessMode =
  | "off"
  | "block-bidirectional"
  | "block-ingress";

export interface Scenario {
  readonly vpcs?: readonly Vpc[];
  readonly subnets?: readonly Subnet[];
  readonly routeTables?: readonly RouteTable[];
  readonly offerings?: readonly InstanceTypeOffering[];
  readonly natGateways?: readonly NatGateway[];
  readonly natGatewayError?: boolean;
  readonly subnetLookupErrorIds?: readonly string[];
}

export interface FakeClient extends Ec2ClientLike {
  readonly commands: Ec2Command[];
}

export const createClient = (scenario: Scenario): FakeClient => {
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
      throw new Error("Unexpected EC2 command in fake client");
    },
  };
};

export const vpc = (overrides: Partial<Vpc> = {}): Vpc => ({
  VpcId: VPC_ID,
  IsDefault: true,
  ...overrides,
});

export const subnet = (overrides: Partial<Subnet> = {}): Subnet => ({
  SubnetId: SUBNET_ID,
  VpcId: VPC_ID,
  AvailabilityZone: AZ,
  State: "available",
  ...overrides,
});

export const igwRoute = (overrides: Partial<Route> = {}): Route => ({
  DestinationCidrBlock: "0.0.0.0/0",
  GatewayId: IGW_ID,
  State: "active",
  ...overrides,
});

export const natRoute = (overrides: Partial<Route> = {}): Route => ({
  DestinationCidrBlock: "0.0.0.0/0",
  NatGatewayId: NAT_GATEWAY_ID,
  State: "active",
  ...overrides,
});

export const natGateway = (
  overrides: Partial<NatGateway> = {},
): NatGateway => ({
  NatGatewayId: NAT_GATEWAY_ID,
  SubnetId: SUBNET_ID,
  ...overrides,
});

export const withBpa = (
  mode: BlockPublicAccessMode | undefined,
): Partial<Subnet> => ({
  BlockPublicAccessStates:
    mode === undefined ? undefined : { InternetGatewayBlockMode: mode },
});

export const routeTableFor = (
  subnetId: string,
  routes: readonly Route[],
  overrides: Partial<RouteTable> = {},
): RouteTable => ({
  RouteTableId: `rtb-${subnetId}`,
  VpcId: VPC_ID,
  Associations: [{ SubnetId: subnetId, Main: false }],
  Routes: [...routes],
  ...overrides,
});

export const publicRouteTable = (
  overrides: Partial<RouteTable> = {},
): RouteTable => ({
  RouteTableId: "rtb-public",
  VpcId: VPC_ID,
  Associations: [{ Main: true }],
  Routes: [igwRoute()],
  ...overrides,
});

export const offering = (
  overrides: Partial<InstanceTypeOffering> = {},
): InstanceTypeOffering => ({
  InstanceType: INSTANCE_TYPE,
  Location: AZ,
  LocationType: "availability-zone",
  ...overrides,
});

export interface ResolveOptions {
  readonly subnetId?: string;
  readonly exposure?: ExposureMode;
}

export const resolve = (scenario: Scenario, options: ResolveOptions = {}) =>
  resolveNetwork(
    {
      region: REGION,
      subnetId: options.subnetId,
      instanceType: INSTANCE_TYPE,
      exposure: options.exposure ?? "caddy",
    },
    { client: createClient(scenario) },
  );
