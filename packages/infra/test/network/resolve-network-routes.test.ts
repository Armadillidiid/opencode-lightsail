import type { Route } from "@aws-sdk/client-ec2";
import { describe, expect, it } from "vitest";
import {
  HIGH_SUBNET_ID,
  IGW_ID,
  LOW_SUBNET_ID,
  SUBNET_ID,
  igwRoute,
  natRoute,
  offering,
  publicRouteTable,
  resolve,
  routeTableFor,
  subnet,
  vpc,
} from "./resolve-network-fixtures.ts";

describe("resolveNetwork route validation", () => {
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
          EgressOnlyInternetGatewayId: "eigw-0123456789abcdef0",
          State: "active",
        },
        pattern: /egress-only internet gateway "eigw-0123456789abcdef0"/,
      },
      {
        route: {
          DestinationCidrBlock: "0.0.0.0/0",
          CarrierGatewayId: "cagw-0123456789abcdef0",
          State: "active",
        },
        pattern: /carrier gateway "cagw-0123456789abcdef0"/,
      },
      {
        route: {
          DestinationCidrBlock: "0.0.0.0/0",
          LocalGatewayId: "lgw-0123456789abcdef0",
          State: "active",
        },
        pattern: /local gateway "lgw-0123456789abcdef0"/,
      },
      {
        route: {
          DestinationCidrBlock: "0.0.0.0/0",
          CoreNetworkArn:
            "arn:aws:networkmanager::123456789012:core-network/core-network-0123456789abcdef0",
          State: "active",
        },
        pattern:
          /core network "arn:aws:networkmanager::123456789012:core-network\/core-network-0123456789abcdef0"/,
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
});
