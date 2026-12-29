import {
  DescribeNatGatewaysCommand,
  DescribeSubnetsCommand,
} from "@aws-sdk/client-ec2";
import { describe, expect, it } from "vitest";
import { resolveNetwork } from "../../lib/network/resolve-network.ts";
import {
  AZ,
  INSTANCE_TYPE,
  NAT_GATEWAY_ID,
  NAT_SUBNET_ID,
  REGION,
  SUBNET_ID,
  type Scenario,
  VPC_ID,
  createClient,
  natGateway,
  natRoute,
  offering,
  publicRouteTable,
  resolve,
  routeTableFor,
  subnet,
  vpc,
  withBpa,
} from "./resolve-network-fixtures.ts";

describe("resolveNetwork Block Public Access and NAT cutoff", () => {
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

  it("treats a gateway-subnet DescribeSubnets failure as not cut off", async () => {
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

  it("treats missing NAT gateway or gateway-subnet rows as not cut off", async () => {
    const scenarios: ReadonlyArray<Scenario> = [
      { natGateways: [] },
      {
        natGateways: [natGateway({ SubnetId: NAT_SUBNET_ID })],
      },
    ];
    for (const scenario of scenarios) {
      const result = await resolve(
        {
          subnets: [subnet(withBpa("block-bidirectional"))],
          routeTables: [routeTableFor(SUBNET_ID, [natRoute()])],
          offerings: [offering()],
          ...scenario,
        },
        { subnetId: SUBNET_ID, exposure: "tailscale" },
      );
      expect(result).toEqual({
        vpcId: VPC_ID,
        subnetId: SUBNET_ID,
        availabilityZone: AZ,
        egressKind: "nat",
      });
    }
  });
});
