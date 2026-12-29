import {
  DescribeInstanceTypeOfferingsCommand,
  DescribeNatGatewaysCommand,
  DescribeSubnetsCommand,
  DescribeVpcsCommand,
} from "@aws-sdk/client-ec2";
import { describe, expect, it } from "vitest";
import { resolveNetwork } from "../../lib/network/resolve-network.ts";
import {
  AZ,
  HIGH_SUBNET_ID,
  INSTANCE_TYPE,
  LOW_SUBNET_ID,
  NAT_SUBNET_ID,
  REGION,
  SUBNET_ID,
  VPC_ID,
  createClient,
  igwRoute,
  natGateway,
  natRoute,
  offering,
  publicRouteTable,
  resolve,
  routeTableFor,
  subnet,
  vpc,
} from "./resolve-network-fixtures.ts";

describe("resolveNetwork selection and exposure compatibility", () => {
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
});
