import {
  type InstanceTypeOffering,
  type NatGateway,
  type Subnet,
  type Route,
  type RouteTable,
  type Vpc,
} from "@aws-sdk/client-ec2";
import type { ExposureMode } from "../../lib/config/types.ts";
import { resolveNetwork } from "../../lib/network/resolve-network.ts";
import {
  createFakeEc2Client as createClient,
  type Ec2Scenario,
} from "../helpers/ec2-fake.ts";

export { createClient };
export type { Ec2Scenario as Scenario };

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

export const resolve = (scenario: Ec2Scenario, options: ResolveOptions = {}) =>
  resolveNetwork(
    {
      region: REGION,
      subnetId: options.subnetId,
      instanceType: INSTANCE_TYPE,
      exposure: options.exposure ?? "caddy",
    },
    { client: createClient(scenario) },
  );
