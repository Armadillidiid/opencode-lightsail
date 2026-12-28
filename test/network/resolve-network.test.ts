import {
  DescribeInstanceTypeOfferingsCommand,
  DescribeRouteTablesCommand,
  DescribeSubnetsCommand,
  DescribeVpcBlockPublicAccessExclusionsCommand,
  DescribeVpcBlockPublicAccessOptionsCommand,
  DescribeVpcsCommand,
  type InstanceTypeOffering,
  type Subnet,
  type RouteTable,
  type Vpc,
  type VpcBlockPublicAccessExclusion,
} from "@aws-sdk/client-ec2";
import { describe, expect, it } from "vitest";
import {
  resolveNetwork,
  type Ec2ClientLike,
  type Ec2Command,
  type Ec2Response,
} from "../../lib/network/resolve-network.ts";

const REGION = "eu-west-2";
const INSTANCE_TYPE = "t3.medium";
const VPC_ID = "vpc-0123456789abcdef0";
const SUBNET_ID = "subnet-0123456789abcdef0";
const AZ = "eu-west-2a";
const IGW_ID = "igw-0123456789abcdef0";

interface Scenario {
  readonly vpcs?: readonly Vpc[];
  readonly subnets?: readonly Subnet[];
  readonly routeTables?: readonly RouteTable[];
  readonly offerings?: readonly InstanceTypeOffering[];
  readonly bpaMode?: "off" | "block-bidirectional" | "block-ingress";
  readonly exclusions?: readonly VpcBlockPublicAccessExclusion[];
}

interface FakeClient extends Ec2ClientLike {
  readonly commands: Ec2Command[];
}

const createClient = (scenario: Scenario): FakeClient => {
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
      if (command instanceof DescribeVpcBlockPublicAccessOptionsCommand) {
        return {
          VpcBlockPublicAccessOptions: {
            InternetGatewayBlockMode: scenario.bpaMode ?? "off",
          },
        };
      }
      if (command instanceof DescribeVpcBlockPublicAccessExclusionsCommand) {
        return {
          VpcBlockPublicAccessExclusions: scenario.exclusions ?? [],
        };
      }
      throw new Error("Unexpected EC2 command in fake client");
    },
  };
};

const vpc = (overrides: Partial<Vpc> = {}): Vpc => ({
  VpcId: VPC_ID,
  IsDefault: true,
  ...overrides,
});

const subnet = (overrides: Partial<Subnet> = {}): Subnet => ({
  SubnetId: SUBNET_ID,
  VpcId: VPC_ID,
  AvailabilityZone: AZ,
  State: "available",
  ...overrides,
});

const publicRouteTable = (overrides: Partial<RouteTable> = {}): RouteTable => ({
  RouteTableId: "rtb-public",
  VpcId: VPC_ID,
  Associations: [{ Main: true }],
  Routes: [
    {
      DestinationCidrBlock: "0.0.0.0/0",
      GatewayId: IGW_ID,
      State: "active",
    },
  ],
  ...overrides,
});

const offering = (
  overrides: Partial<InstanceTypeOffering> = {},
): InstanceTypeOffering => ({
  InstanceType: INSTANCE_TYPE,
  Location: AZ,
  LocationType: "availability-zone",
  ...overrides,
});

const resolve = (scenario: Scenario, subnetId?: string) =>
  resolveNetwork({
    region: REGION,
    subnetId,
    instanceType: INSTANCE_TYPE,
    client: createClient(scenario),
  });

describe("resolveNetwork", () => {
  it("uses an explicit subnet and validates it without selecting a VPC", async () => {
    const client = createClient({
      subnets: [subnet()],
      routeTables: [publicRouteTable()],
      offerings: [offering()],
    });
    const result = await resolveNetwork({
      region: REGION,
      subnetId: SUBNET_ID,
      instanceType: INSTANCE_TYPE,
      client,
    });
    expect(result).toEqual({
      vpcId: VPC_ID,
      subnetId: SUBNET_ID,
      availabilityZone: AZ,
    });
    expect(
      client.commands.some((command) => command instanceof DescribeVpcsCommand),
    ).toBe(false);
    const subnetCommand = client.commands.find(
      (command) => command instanceof DescribeSubnetsCommand,
    );
    expect(subnetCommand).toBeInstanceOf(DescribeSubnetsCommand);
    if (subnetCommand instanceof DescribeSubnetsCommand) {
      expect(subnetCommand.input.SubnetIds).toEqual([SUBNET_ID]);
    }
  });

  it("prefers the default VPC and picks a public subnet when subnetId is omitted", async () => {
    const nonDefaultVpcId = "vpc-0aaaaaaaaaaaaaaaa";
    const privateSubnetId = "subnet-00000000000000000";
    const result = await resolve({
      vpcs: [
        vpc({ VpcId: nonDefaultVpcId, IsDefault: false }),
        vpc({ VpcId: VPC_ID, IsDefault: true }),
      ],
      subnets: [
        subnet({
          SubnetId: privateSubnetId,
          VpcId: nonDefaultVpcId,
        }),
        subnet({
          SubnetId: privateSubnetId,
          VpcId: VPC_ID,
        }),
        subnet(),
      ],
      routeTables: [
        publicRouteTable({ VpcId: nonDefaultVpcId }),
        publicRouteTable({
          RouteTableId: "rtb-private",
          VpcId: VPC_ID,
          Associations: [
            {
              SubnetId: privateSubnetId,
            },
          ],
          Routes: [
            {
              DestinationCidrBlock: "0.0.0.0/0",
              NatGatewayId: "nat-0123456789abcdef0",
              State: "active",
            },
          ],
        }),
        publicRouteTable(),
      ],
      offerings: [offering()],
    });
    expect(result).toEqual({
      vpcId: VPC_ID,
      subnetId: SUBNET_ID,
      availabilityZone: AZ,
    });
  });

  it("falls back to the region's only VPC when no default VPC exists", async () => {
    const result = await resolve({
      vpcs: [vpc({ IsDefault: false })],
      subnets: [subnet()],
      routeTables: [publicRouteTable()],
      offerings: [offering()],
    });
    expect(result).toEqual({
      vpcId: VPC_ID,
      subnetId: SUBNET_ID,
      availabilityZone: AZ,
    });
  });

  it("fails clearly when the region has no VPCs", async () => {
    await expect(resolve({ vpcs: [] })).rejects.toThrow(
      /No VPC found in region "eu-west-2".*subnetId/,
    );
  });

  it("fails clearly on multiple VPCs without a default or subnetId", async () => {
    await expect(
      resolve({
        vpcs: [
          vpc({ VpcId: "vpc-0aaaaaaaaaaaaaaaa", IsDefault: false }),
          vpc({ VpcId: "vpc-0bbbbbbbbbbbbbbbb", IsDefault: false }),
        ],
      }),
    ).rejects.toThrow(/Multiple VPCs found.*subnetId/);
  });

  it("rejects a missing explicit subnet", async () => {
    await expect(
      resolve({ subnets: [] }, "subnet-0ffffffffffffffff"),
    ).rejects.toThrow(
      /Subnet "subnet-0ffffffffffffffff" was not found in region "eu-west-2"/,
    );
  });

  it("rejects an unavailable subnet", async () => {
    await expect(
      resolve(
        {
          subnets: [subnet({ State: "pending" })],
          routeTables: [publicRouteTable()],
          offerings: [offering()],
        },
        SUBNET_ID,
      ),
    ).rejects.toThrow(/not available/);
  });

  it("rejects a NAT-only default route", async () => {
    await expect(
      resolve(
        {
          subnets: [subnet()],
          routeTables: [
            publicRouteTable({
              Routes: [
                {
                  DestinationCidrBlock: "0.0.0.0/0",
                  NatGatewayId: "nat-0123456789abcdef0",
                  State: "active",
                },
              ],
            }),
          ],
          offerings: [offering()],
        },
        SUBNET_ID,
      ),
    ).rejects.toThrow(/NAT|internet gateway/i);
  });

  it("rejects an inactive internet gateway default route", async () => {
    await expect(
      resolve(
        {
          subnets: [subnet()],
          routeTables: [
            publicRouteTable({
              Routes: [
                {
                  DestinationCidrBlock: "0.0.0.0/0",
                  GatewayId: IGW_ID,
                  State: "blackhole",
                },
              ],
            }),
          ],
          offerings: [offering()],
        },
        SUBNET_ID,
      ),
    ).rejects.toThrow(/not active.*blackhole/);
  });

  it("rejects a route table without an IPv4 default route", async () => {
    await expect(
      resolve(
        {
          subnets: [subnet()],
          routeTables: [
            publicRouteTable({
              Routes: [
                {
                  DestinationCidrBlock: "10.0.0.0/16",
                  GatewayId: "local",
                  State: "active",
                },
              ],
            }),
          ],
          offerings: [offering()],
        },
        SUBNET_ID,
      ),
    ).rejects.toThrow(/no IPv4 default route 0\.0\.0\.0\/0/);
  });

  it("accepts a main route table when no explicit subnet association exists", async () => {
    const result = await resolve(
      {
        subnets: [subnet()],
        routeTables: [publicRouteTable()],
        offerings: [offering()],
      },
      SUBNET_ID,
    );
    expect(result.subnetId).toBe(SUBNET_ID);
  });

  it("rejects an availability zone that does not offer the instance type", async () => {
    await expect(
      resolve(
        {
          subnets: [subnet()],
          routeTables: [publicRouteTable()],
          offerings: [offering({ Location: "eu-west-2b" })],
        },
        SUBNET_ID,
      ),
    ).rejects.toThrow(
      /Availability Zone "eu-west-2a" does not offer instance type "t3.medium"/,
    );
  });

  it("rejects subnets blocked by VPC Block Public Access", async () => {
    for (const bpaMode of ["block-bidirectional", "block-ingress"] as const) {
      await expect(
        resolve(
          {
            subnets: [subnet()],
            routeTables: [publicRouteTable()],
            offerings: [offering()],
            bpaMode,
            exclusions: [],
          },
          SUBNET_ID,
        ),
      ).rejects.toThrow(/VPC Block Public Access blocks subnet/);
    }
  });

  it("rejects allow-egress and inactive BPA exclusions", async () => {
    for (const exclusion of [
      {
        ResourceArn: `arn:aws:ec2:eu-west-2:123456789012:subnet/${SUBNET_ID}`,
        InternetGatewayExclusionMode: "allow-egress" as const,
        State: "create-complete" as const,
      },
      {
        ResourceArn: `arn:aws:ec2:eu-west-2:123456789012:subnet/${SUBNET_ID}`,
        InternetGatewayExclusionMode: "allow-bidirectional" as const,
        State: "delete-complete" as const,
      },
    ]) {
      await expect(
        resolve(
          {
            subnets: [subnet()],
            routeTables: [publicRouteTable()],
            offerings: [offering()],
            bpaMode: "block-bidirectional",
            exclusions: [exclusion],
          },
          SUBNET_ID,
        ),
      ).rejects.toThrow(/VPC Block Public Access blocks subnet/);
    }
  });

  it("accepts an active allow-bidirectional BPA exclusion for the subnet or VPC", async () => {
    for (const resource of [`subnet/${SUBNET_ID}`, `vpc/${VPC_ID}`]) {
      const result = await resolve(
        {
          subnets: [subnet()],
          routeTables: [publicRouteTable()],
          offerings: [offering()],
          bpaMode: "block-bidirectional",
          exclusions: [
            {
              ResourceArn: `arn:aws:ec2:eu-west-2:123456789012:${resource}`,
              InternetGatewayExclusionMode: "allow-bidirectional",
              State: "create-complete",
            },
          ],
        },
        SUBNET_ID,
      );
      expect(result.subnetId).toBe(SUBNET_ID);
    }
  });

  it("reports NAT-only subnets when selecting inside a VPC", async () => {
    await expect(
      resolve({
        vpcs: [vpc()],
        subnets: [subnet()],
        routeTables: [
          publicRouteTable({
            Routes: [
              {
                DestinationCidrBlock: "0.0.0.0/0",
                NatGatewayId: "nat-0123456789abcdef0",
                State: "active",
              },
            ],
          }),
        ],
        offerings: [offering()],
      }),
    ).rejects.toThrow(/No usable public subnet found.*NAT|internet gateway/);
  });
});
