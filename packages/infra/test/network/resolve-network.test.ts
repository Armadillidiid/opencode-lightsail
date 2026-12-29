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
import { describe, expect, it } from "vitest";
import type { ExposureMode } from "../../lib/config/types.ts";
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
const LOW_SUBNET_ID = "subnet-00000000000000000";
const HIGH_SUBNET_ID = "subnet-0ffffffffffffffff";
const NAT_SUBNET_ID = "subnet-0aaaaaaaaaaaaaaaa";
const AZ = "eu-west-2a";
const IGW_ID = "igw-0123456789abcdef0";
const NAT_GATEWAY_ID = "nat-0123456789abcdef0";

type BlockPublicAccessMode = "off" | "block-bidirectional" | "block-ingress";

interface Scenario {
  readonly vpcs?: readonly Vpc[];
  readonly subnets?: readonly Subnet[];
  readonly routeTables?: readonly RouteTable[];
  readonly offerings?: readonly InstanceTypeOffering[];
  readonly natGateways?: readonly NatGateway[];
  readonly natGatewayError?: boolean;
  readonly subnetLookupErrorIds?: readonly string[];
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

const igwRoute = (overrides: Partial<Route> = {}): Route => ({
  DestinationCidrBlock: "0.0.0.0/0",
  GatewayId: IGW_ID,
  State: "active",
  ...overrides,
});

const natRoute = (overrides: Partial<Route> = {}): Route => ({
  DestinationCidrBlock: "0.0.0.0/0",
  NatGatewayId: NAT_GATEWAY_ID,
  State: "active",
  ...overrides,
});

const natGateway = (overrides: Partial<NatGateway> = {}): NatGateway => ({
  NatGatewayId: NAT_GATEWAY_ID,
  SubnetId: SUBNET_ID,
  ...overrides,
});

const withBpa = (mode: BlockPublicAccessMode | undefined): Partial<Subnet> => ({
  BlockPublicAccessStates:
    mode === undefined ? undefined : { InternetGatewayBlockMode: mode },
});

const routeTableFor = (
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

const publicRouteTable = (overrides: Partial<RouteTable> = {}): RouteTable => ({
  RouteTableId: "rtb-public",
  VpcId: VPC_ID,
  Associations: [{ Main: true }],
  Routes: [igwRoute()],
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

interface ResolveOptions {
  readonly subnetId?: string;
  readonly exposure?: ExposureMode;
}

const resolve = (scenario: Scenario, options: ResolveOptions = {}) =>
  resolveNetwork(
    {
      region: REGION,
      subnetId: options.subnetId,
      instanceType: INSTANCE_TYPE,
      exposure: options.exposure ?? "caddy",
    },
    { client: createClient(scenario) },
  );

describe("resolveNetwork", () => {
  it("uses an explicit IGW subnet and validates it without selecting a VPC", async () => {
    const client = createClient({
      subnets: [subnet()],
      routeTables: [publicRouteTable()],
      offerings: [offering()],
    });
    const result = await resolveNetwork(
      {
        region: REGION,
        subnetId: SUBNET_ID,
        instanceType: INSTANCE_TYPE,
        exposure: "caddy",
      },
      { client },
    );
    expect(result).toEqual({
      vpcId: VPC_ID,
      subnetId: SUBNET_ID,
      availabilityZone: AZ,
      egressKind: "igw",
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

  it("accepts an explicit NAT subnet for Tailscale exposure", async () => {
    const client = createClient({
      subnets: [subnet()],
      routeTables: [publicRouteTable({ Routes: [natRoute()] })],
      offerings: [offering()],
    });
    const result = await resolveNetwork(
      {
        region: REGION,
        subnetId: SUBNET_ID,
        instanceType: INSTANCE_TYPE,
        exposure: "tailscale",
      },
      { client },
    );
    expect(result).toEqual({
      vpcId: VPC_ID,
      subnetId: SUBNET_ID,
      availabilityZone: AZ,
      egressKind: "nat",
    });
    expect(
      client.commands.some((command) => command instanceof DescribeVpcsCommand),
    ).toBe(false);
  });

  it("rejects an explicit NAT subnet when exposure is caddy", async () => {
    await expect(
      resolve(
        {
          subnets: [subnet()],
          routeTables: [publicRouteTable({ Routes: [natRoute()] })],
          offerings: [offering()],
        },
        { subnetId: SUBNET_ID, exposure: "caddy" },
      ),
    ).rejects.toThrow(
      /targets NAT gateway "nat-0123456789abcdef0".*exposure "caddy" requires a public internet-gateway subnet.*Use exposure "tailscale"/,
    );
  });

  it("prefers the default VPC and selects its IGW subnet over a NAT subnet", async () => {
    const nonDefaultVpcId = "vpc-0aaaaaaaaaaaaaaaa";
    const result = await resolve({
      vpcs: [
        vpc({ VpcId: nonDefaultVpcId, IsDefault: false }),
        vpc({ VpcId: VPC_ID, IsDefault: true }),
      ],
      subnets: [
        subnet({
          SubnetId: LOW_SUBNET_ID,
          VpcId: nonDefaultVpcId,
        }),
        subnet({
          SubnetId: LOW_SUBNET_ID,
          VpcId: VPC_ID,
        }),
        subnet({
          SubnetId: SUBNET_ID,
          VpcId: VPC_ID,
        }),
      ],
      routeTables: [
        publicRouteTable({ VpcId: nonDefaultVpcId }),
        routeTableFor(LOW_SUBNET_ID, [natRoute()]),
        routeTableFor(SUBNET_ID, [igwRoute()]),
      ],
      offerings: [offering()],
    });
    expect(result).toEqual({
      vpcId: VPC_ID,
      subnetId: SUBNET_ID,
      availabilityZone: AZ,
      egressKind: "igw",
    });
  });

  it("prefers IGW over NAT in both default-VPC and only-VPC discovery", async () => {
    for (const vpcs of [
      [vpc({ IsDefault: true })],
      [vpc({ IsDefault: false })],
    ]) {
      const result = await resolve({
        vpcs,
        subnets: [
          subnet({ SubnetId: LOW_SUBNET_ID }),
          subnet({ SubnetId: SUBNET_ID }),
        ],
        routeTables: [
          routeTableFor(LOW_SUBNET_ID, [natRoute()]),
          routeTableFor(SUBNET_ID, [igwRoute()]),
        ],
        offerings: [offering()],
      });
      expect(result).toEqual({
        vpcId: VPC_ID,
        subnetId: SUBNET_ID,
        availabilityZone: AZ,
        egressKind: "igw",
      });
    }
  });

  it("uses subnet ID as the deterministic tie-break within an egress kind", async () => {
    const igw = await resolve({
      vpcs: [vpc()],
      subnets: [
        subnet({ SubnetId: HIGH_SUBNET_ID }),
        subnet({ SubnetId: LOW_SUBNET_ID }),
      ],
      routeTables: [
        routeTableFor(HIGH_SUBNET_ID, [igwRoute()]),
        routeTableFor(LOW_SUBNET_ID, [igwRoute()]),
      ],
      offerings: [offering()],
    });
    expect(igw.subnetId).toBe(LOW_SUBNET_ID);
    expect(igw.egressKind).toBe("igw");

    const nat = await resolve(
      {
        vpcs: [vpc({ IsDefault: false })],
        subnets: [
          subnet({ SubnetId: HIGH_SUBNET_ID }),
          subnet({ SubnetId: LOW_SUBNET_ID }),
        ],
        routeTables: [
          routeTableFor(HIGH_SUBNET_ID, [natRoute()]),
          routeTableFor(LOW_SUBNET_ID, [natRoute()]),
        ],
        offerings: [offering()],
      },
      { exposure: "tailscale" },
    );
    expect(nat.subnetId).toBe(LOW_SUBNET_ID);
    expect(nat.egressKind).toBe("nat");
  });

  it("accepts a NAT-only VPC for Tailscale exposure in default and only-VPC discovery", async () => {
    for (const vpcs of [
      [vpc({ IsDefault: true })],
      [vpc({ IsDefault: false })],
    ]) {
      const result = await resolve(
        {
          vpcs,
          subnets: [subnet({ SubnetId: NAT_SUBNET_ID })],
          routeTables: [
            routeTableFor(NAT_SUBNET_ID, [natRoute()], { VpcId: VPC_ID }),
          ],
          offerings: [offering()],
        },
        { exposure: "tailscale" },
      );
      expect(result).toEqual({
        vpcId: VPC_ID,
        subnetId: NAT_SUBNET_ID,
        availabilityZone: AZ,
        egressKind: "nat",
      });
    }
  });

  it("ends the only-VPC fallback without IGW candidates when caddy only sees NAT", async () => {
    await expect(
      resolve({
        vpcs: [vpc({ IsDefault: false })],
        subnets: [subnet()],
        routeTables: [routeTableFor(SUBNET_ID, [natRoute()])],
        offerings: [offering()],
      }),
    ).rejects.toThrow(
      /No usable internet-gateway subnet found[\s\S]*NAT gateway "nat-0123456789abcdef0"; exposure "caddy" requires a public internet-gateway subnet[\s\S]*Use exposure "tailscale"/,
    );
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
      resolve({ subnets: [] }, { subnetId: "subnet-0ffffffffffffffff" }),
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
        { subnetId: SUBNET_ID },
      ),
    ).rejects.toThrow(/not available/);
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
        { subnetId: SUBNET_ID },
      ),
    ).rejects.toThrow(/no IPv4 default route 0\.0\.0\.0\/0/);
  });

  it("does not fall back to the main route table when an explicit association has no egress", async () => {
    await expect(
      resolve(
        {
          subnets: [subnet()],
          routeTables: [
            publicRouteTable(),
            routeTableFor(SUBNET_ID, [
              {
                DestinationCidrBlock: "10.0.0.0/16",
                GatewayId: "local",
                State: "active",
              },
            ]),
          ],
          offerings: [offering()],
        },
        { subnetId: SUBNET_ID },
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
      { subnetId: SUBNET_ID },
    );
    expect(result.subnetId).toBe(SUBNET_ID);
    expect(result.egressKind).toBe("igw");
  });

  it("rejects missing route table associations when multiple tables exist without a single default", async () => {
    await expect(
      resolve(
        {
          subnets: [subnet()],
          routeTables: [
            publicRouteTable({
              RouteTableId: "rtb-one",
              Associations: [],
            }),
            publicRouteTable({
              RouteTableId: "rtb-two",
              Associations: [],
            }),
          ],
          offerings: [offering()],
        },
        { subnetId: SUBNET_ID },
      ),
    ).rejects.toThrow(/has no route table with an active IPv4/);
  });

  it("rejects inactive and blackholed routes with the dead target named", async () => {
    await expect(
      resolve(
        {
          subnets: [subnet()],
          routeTables: [
            routeTableFor(SUBNET_ID, [igwRoute({ State: "blackhole" })]),
          ],
          offerings: [offering()],
        },
        { subnetId: SUBNET_ID },
      ),
    ).rejects.toThrow(
      /default route 0\.0\.0\.0\/0 to internet gateway "igw-0123456789abcdef0" is not active \(state: blackhole\)/,
    );

    await expect(
      resolve(
        {
          subnets: [subnet()],
          routeTables: [
            routeTableFor(SUBNET_ID, [natRoute({ State: "blackhole" })]),
          ],
          offerings: [offering()],
        },
        { subnetId: SUBNET_ID, exposure: "tailscale" },
      ),
    ).rejects.toThrow(
      /default route 0\.0\.0\.0\/0 to NAT gateway "nat-0123456789abcdef0" is not active \(state: blackhole\)/,
    );
  });

  it("rejects a missing route state as not active with the target named", async () => {
    const route: Route = {
      DestinationCidrBlock: "0.0.0.0/0",
      GatewayId: IGW_ID,
    };
    await expect(
      resolve(
        {
          subnets: [subnet()],
          routeTables: [routeTableFor(SUBNET_ID, [route])],
          offerings: [offering()],
        },
        { subnetId: SUBNET_ID },
      ),
    ).rejects.toThrow(
      /default route 0\.0\.0\.0\/0 to internet gateway "igw-0123456789abcdef0" is not active \(state: missing\)/,
    );
  });

  it("rejects unsupported default-route targets", async () => {
    const unsupportedRoutes: ReadonlyArray<{
      readonly route: Route;
      readonly pattern: RegExp;
    }> = [
      {
        route: {
          DestinationCidrBlock: "0.0.0.0/0",
          TransitGatewayId: "tgw-0123456789abcdef0",
          State: "active",
        },
        pattern: /transit gateway "tgw-0123456789abcdef0"/,
      },
      {
        route: {
          DestinationCidrBlock: "0.0.0.0/0",
          InstanceId: "i-0123456789abcdef0",
          State: "active",
        },
        pattern: /instance "i-0123456789abcdef0"/,
      },
      {
        route: {
          DestinationCidrBlock: "0.0.0.0/0",
          NetworkInterfaceId: "eni-0123456789abcdef0",
          State: "active",
        },
        pattern: /network interface "eni-0123456789abcdef0"/,
      },
      {
        route: {
          DestinationCidrBlock: "0.0.0.0/0",
          VpcPeeringConnectionId: "pcx-0123456789abcdef0",
          State: "active",
        },
        pattern: /VPC peering connection "pcx-0123456789abcdef0"/,
      },
      {
        route: {
          DestinationCidrBlock: "0.0.0.0/0",
          GatewayId: "vgw-0123456789abcdef0",
          State: "active",
        },
        pattern: /gateway "vgw-0123456789abcdef0"/,
      },
      {
        route: {
          DestinationCidrBlock: "0.0.0.0/0",
          NatGatewayId: "ngw-0123456789abcdef0",
          State: "active",
        },
        pattern: /NAT gateway "ngw-0123456789abcdef0"/,
      },
      {
        route: {
          DestinationCidrBlock: "0.0.0.0/0",
          State: "active",
        },
        pattern: /unknown target "unknown"/,
      },
    ];
    for (const { route, pattern } of unsupportedRoutes) {
      await expect(
        resolve(
          {
            subnets: [subnet()],
            routeTables: [routeTableFor(SUBNET_ID, [route])],
            offerings: [offering()],
          },
          { subnetId: SUBNET_ID, exposure: "tailscale" },
        ),
      ).rejects.toThrow(pattern);
    }
  });

  it("aggregates discovery failures and names the dead route target", async () => {
    const error = await resolve({
      vpcs: [vpc()],
      subnets: [
        subnet({ SubnetId: LOW_SUBNET_ID }),
        subnet({ SubnetId: HIGH_SUBNET_ID }),
      ],
      routeTables: [
        routeTableFor(LOW_SUBNET_ID, [igwRoute({ State: "blackhole" })]),
        routeTableFor(HIGH_SUBNET_ID, [
          {
            DestinationCidrBlock: "10.0.0.0/16",
            GatewayId: "local",
            State: "active",
          },
        ]),
      ],
      offerings: [offering()],
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    if (error instanceof Error) {
      expect(error.message).toContain(`Subnet "${LOW_SUBNET_ID}"`);
      expect(error.message).toContain(
        'internet gateway "igw-0123456789abcdef0" is not active (state: blackhole)',
      );
      expect(error.message).toContain(`Subnet "${HIGH_SUBNET_ID}"`);
    }
  });

  it("rejects an availability zone that does not offer the instance type", async () => {
    await expect(
      resolve(
        {
          subnets: [subnet()],
          routeTables: [publicRouteTable()],
          offerings: [offering({ Location: "eu-west-2b" })],
        },
        { subnetId: SUBNET_ID },
      ),
    ).rejects.toThrow(
      /Availability Zone "eu-west-2a" does not offer instance type "t3.medium"/,
    );
  });

  it("applies availability-zone checks to explicit NAT pins", async () => {
    await expect(
      resolve(
        {
          subnets: [subnet()],
          routeTables: [publicRouteTable({ Routes: [natRoute()] })],
          offerings: [offering({ Location: "eu-west-2b" })],
        },
        { subnetId: SUBNET_ID, exposure: "tailscale" },
      ),
    ).rejects.toThrow(
      /Availability Zone "eu-west-2a" does not offer instance type "t3.medium"/,
    );
  });

  it("rejects IGW candidates blocked by effective per-subnet BPA and allows off or missing state", async () => {
    for (const mode of ["block-ingress", "block-bidirectional"] as const) {
      for (const options of [{ subnetId: SUBNET_ID }, {}]) {
        const client = createClient({
          vpcs: [vpc()],
          subnets: [subnet(withBpa(mode))],
          routeTables: [publicRouteTable()],
          offerings: [offering()],
        });
        await expect(
          resolveNetwork(
            {
              region: REGION,
              subnetId: options.subnetId,
              instanceType: INSTANCE_TYPE,
              exposure: "caddy",
            },
            { client },
          ),
        ).rejects.toThrow(
          new RegExp(
            `VPC Block Public Access blocks internet-gateway subnet "${SUBNET_ID}" in VPC "${VPC_ID}" \\(mode: ${mode}\\)`,
          ),
        );
      }
    }

    for (const state of [
      withBpa("off"),
      withBpa(undefined),
      { BlockPublicAccessStates: {} },
      {},
    ]) {
      for (const options of [{ subnetId: SUBNET_ID }, {}]) {
        const result = await resolve(
          {
            vpcs: [vpc()],
            subnets: [subnet(state)],
            routeTables: [publicRouteTable()],
            offerings: [offering()],
          },
          options,
        );
        expect(result).toEqual({
          vpcId: VPC_ID,
          subnetId: SUBNET_ID,
          availabilityZone: AZ,
          egressKind: "igw",
        });
      }
    }
  });

  it("never calls global BPA APIs or DescribeNatGateways for IGW candidates", async () => {
    const explicitClient = createClient({
      subnets: [subnet(withBpa("off"))],
      routeTables: [publicRouteTable()],
      offerings: [offering()],
      natGateways: [natGateway()],
    });
    await resolveNetwork(
      {
        region: REGION,
        subnetId: SUBNET_ID,
        instanceType: INSTANCE_TYPE,
        exposure: "caddy",
      },
      { client: explicitClient },
    );
    const explicitNames = explicitClient.commands.map(
      (command) => command.constructor.name,
    );
    expect(explicitNames).not.toContain(
      "DescribeVpcBlockPublicAccessOptionsCommand",
    );
    expect(explicitNames).not.toContain(
      "DescribeVpcBlockPublicAccessExclusionsCommand",
    );
    expect(explicitNames).not.toContain("DescribeNatGatewaysCommand");

    const discoveryClient = createClient({
      vpcs: [vpc()],
      subnets: [subnet(withBpa("off"))],
      routeTables: [publicRouteTable()],
      offerings: [offering()],
      natGateways: [natGateway()],
    });
    await resolveNetwork(
      {
        region: REGION,
        instanceType: INSTANCE_TYPE,
        exposure: "caddy",
      },
      { client: discoveryClient },
    );
    const discoveryNames = discoveryClient.commands.map(
      (command) => command.constructor.name,
    );
    expect(discoveryNames).not.toContain("DescribeNatGatewaysCommand");
  });

  it("validates preferred IGW candidates before lower-ID NAT candidates without NAT gateway lookups", async () => {
    const client = createClient({
      vpcs: [vpc()],
      subnets: [
        subnet({ SubnetId: LOW_SUBNET_ID }),
        subnet({ SubnetId: HIGH_SUBNET_ID }),
      ],
      routeTables: [
        routeTableFor(LOW_SUBNET_ID, [natRoute()]),
        routeTableFor(HIGH_SUBNET_ID, [igwRoute()]),
      ],
      offerings: [offering()],
      natGateways: [natGateway()],
    });
    const result = await resolveNetwork(
      {
        region: REGION,
        instanceType: INSTANCE_TYPE,
        exposure: "tailscale",
      },
      { client },
    );
    expect(result).toEqual({
      vpcId: VPC_ID,
      subnetId: HIGH_SUBNET_ID,
      availabilityZone: AZ,
      egressKind: "igw",
    });
    expect(
      client.commands.some(
        (command) => command instanceof DescribeNatGatewaysCommand,
      ),
    ).toBe(false);
  });

  it("caches instance-type offering lookups per Availability Zone", async () => {
    const client = createClient({
      vpcs: [vpc()],
      subnets: [
        subnet({ SubnetId: LOW_SUBNET_ID }),
        subnet({ SubnetId: HIGH_SUBNET_ID }),
      ],
      routeTables: [
        routeTableFor(LOW_SUBNET_ID, [igwRoute()]),
        routeTableFor(HIGH_SUBNET_ID, [igwRoute()]),
      ],
      offerings: [],
    });
    await expect(
      resolveNetwork(
        {
          region: REGION,
          instanceType: INSTANCE_TYPE,
          exposure: "caddy",
        },
        { client },
      ),
    ).rejects.toThrow(
      /Availability Zone "eu-west-2a" does not offer instance type "t3.medium"/,
    );
    const offeringCommands = client.commands.filter(
      (command) => command instanceof DescribeInstanceTypeOfferingsCommand,
    );
    expect(offeringCommands).toHaveLength(1);
  });

  it("checks the NAT gateway subnet with DescribeNatGateways and rejects block-bidirectional", async () => {
    for (const options of [{ subnetId: SUBNET_ID }, {}]) {
      const gatewayBlockedClient = createClient({
        vpcs: [vpc()],
        subnets: [subnet(withBpa("block-bidirectional"))],
        routeTables: [routeTableFor(SUBNET_ID, [natRoute()])],
        offerings: [offering()],
        natGateways: [natGateway({ SubnetId: SUBNET_ID })],
      });
      await expect(
        resolveNetwork(
          {
            region: REGION,
            subnetId: options.subnetId,
            instanceType: INSTANCE_TYPE,
            exposure: "tailscale",
          },
          { client: gatewayBlockedClient },
        ),
      ).rejects.toThrow(
        new RegExp(
          `Subnet "${SUBNET_ID}" default route 0\\.0\\.0\\.0/0 targets NAT gateway "${NAT_GATEWAY_ID}" whose subnet "${SUBNET_ID}" in VPC "${VPC_ID}" is blocked by VPC Block Public Access \\(mode: block-bidirectional\\)`,
        ),
      );
      const natCommands = gatewayBlockedClient.commands.filter(
        (command) => command instanceof DescribeNatGatewaysCommand,
      );
      expect(natCommands).toHaveLength(1);
      if (natCommands[0] instanceof DescribeNatGatewaysCommand) {
        expect(natCommands[0].input.NatGatewayIds).toEqual([NAT_GATEWAY_ID]);
      }
    }
  });

  it("allows NAT candidates when the gateway subnet is block-ingress, off, or missing state", async () => {
    for (const state of [
      withBpa("block-ingress"),
      withBpa("off"),
      withBpa(undefined),
      { BlockPublicAccessStates: {} },
    ]) {
      for (const options of [{ subnetId: SUBNET_ID }, {}]) {
        const result = await resolve(
          {
            vpcs: [vpc()],
            subnets: [subnet(state)],
            routeTables: [routeTableFor(SUBNET_ID, [natRoute()])],
            offerings: [offering()],
            natGateways: [natGateway({ SubnetId: SUBNET_ID })],
          },
          { ...options, exposure: "tailscale" },
        );
        expect(result).toEqual({
          vpcId: VPC_ID,
          subnetId: SUBNET_ID,
          availabilityZone: AZ,
          egressKind: "nat",
        });
      }
    }
  });

  it("checks only the NAT gateway subnet BPA, not the candidate subnet BPA", async () => {
    const result = await resolve(
      {
        vpcs: [vpc()],
        subnets: [
          subnet({
            SubnetId: SUBNET_ID,
            ...withBpa("block-bidirectional"),
          }),
          subnet({
            SubnetId: NAT_SUBNET_ID,
            ...withBpa("off"),
          }),
        ],
        routeTables: [routeTableFor(SUBNET_ID, [natRoute()])],
        offerings: [offering()],
        natGateways: [natGateway({ SubnetId: NAT_SUBNET_ID })],
      },
      { subnetId: SUBNET_ID, exposure: "tailscale" },
    );
    expect(result.subnetId).toBe(SUBNET_ID);
    expect(result.egressKind).toBe("nat");
  });

  it("fetches a missing NAT gateway subnet row with DescribeSubnets and applies its BPA state", async () => {
    for (const mode of ["block-bidirectional", "off"] as const) {
      const client = createClient({
        subnets: [
          subnet({ SubnetId: SUBNET_ID }),
          subnet({
            SubnetId: NAT_SUBNET_ID,
            ...withBpa(mode),
          }),
        ],
        routeTables: [routeTableFor(SUBNET_ID, [natRoute()])],
        offerings: [offering()],
        natGateways: [natGateway({ SubnetId: NAT_SUBNET_ID })],
      });
      const request = resolveNetwork(
        {
          region: REGION,
          subnetId: SUBNET_ID,
          instanceType: INSTANCE_TYPE,
          exposure: "tailscale",
        },
        { client },
      );
      if (mode === "block-bidirectional") {
        await expect(request).rejects.toThrow(
          new RegExp(
            `NAT gateway "${NAT_GATEWAY_ID}" whose subnet "${NAT_SUBNET_ID}" in VPC "${VPC_ID}" is blocked by VPC Block Public Access \\(mode: block-bidirectional\\)`,
          ),
        );
      } else {
        await expect(request).resolves.toEqual({
          vpcId: VPC_ID,
          subnetId: SUBNET_ID,
          availabilityZone: AZ,
          egressKind: "nat",
        });
      }
      const subnetCommands = client.commands.filter(
        (command) => command instanceof DescribeSubnetsCommand,
      );
      expect(subnetCommands).toHaveLength(2);
      if (
        subnetCommands[0] instanceof DescribeSubnetsCommand &&
        subnetCommands[1] instanceof DescribeSubnetsCommand
      ) {
        expect(subnetCommands[0].input.SubnetIds).toEqual([SUBNET_ID]);
        expect(subnetCommands[1].input.SubnetIds).toEqual([NAT_SUBNET_ID]);
      }
    }
  });

  it("treats DescribeNatGateways failure as not cut off", async () => {
    const result = await resolve(
      {
        subnets: [subnet(withBpa("block-bidirectional"))],
        routeTables: [routeTableFor(SUBNET_ID, [natRoute()])],
        offerings: [offering()],
        natGatewayError: true,
      },
      { subnetId: SUBNET_ID, exposure: "tailscale" },
    );
    expect(result).toEqual({
      vpcId: VPC_ID,
      subnetId: SUBNET_ID,
      availabilityZone: AZ,
      egressKind: "nat",
    });
  });

  it("treats a missing gateway-subnet lookup failure as not cut off", async () => {
    const client = createClient({
      subnets: [subnet()],
      routeTables: [routeTableFor(SUBNET_ID, [natRoute()])],
      offerings: [offering()],
      natGateways: [natGateway({ SubnetId: NAT_SUBNET_ID })],
      subnetLookupErrorIds: [NAT_SUBNET_ID],
    });
    const result = await resolveNetwork(
      {
        region: REGION,
        subnetId: SUBNET_ID,
        instanceType: INSTANCE_TYPE,
        exposure: "tailscale",
      },
      { client },
    );
    expect(result).toEqual({
      vpcId: VPC_ID,
      subnetId: SUBNET_ID,
      availabilityZone: AZ,
      egressKind: "nat",
    });
    const subnetCommands = client.commands.filter(
      (command) => command instanceof DescribeSubnetsCommand,
    );
    expect(subnetCommands).toHaveLength(2);
  });
});
