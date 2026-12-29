import { describe, expect, it } from "vitest";
import {
  DEFAULT_ROUTE_CIDR,
  activeRouteTableFor,
  describeRouteTarget,
  selectDefaultRoute,
  type ClassifiedRoute,
  type RouteRecord,
  type RouteTableRecord,
  type RouteTarget,
} from "../../lib/network/route-table.ts";

const IGW_ID = "igw-0123456789abcdef0";
const NAT_ID = "nat-0123456789abcdef0";
const SUBNET_ID = "subnet-0123456789abcdef0";
const VPC_ID = "vpc-0123456789abcdef0";

const igwRoute = (overrides: Partial<RouteRecord> = {}): RouteRecord => ({
  DestinationCidrBlock: DEFAULT_ROUTE_CIDR,
  GatewayId: IGW_ID,
  State: "active",
  ...overrides,
});

const natRoute = (overrides: Partial<RouteRecord> = {}): RouteRecord => ({
  DestinationCidrBlock: DEFAULT_ROUTE_CIDR,
  NatGatewayId: NAT_ID,
  State: "active",
  ...overrides,
});

const routeTable = (
  routes: readonly RouteRecord[],
  overrides: Partial<RouteTableRecord> = {},
): RouteTableRecord => ({
  RouteTableId: "rtb-test",
  VpcId: VPC_ID,
  Associations: [{ SubnetId: SUBNET_ID, Main: false }],
  Routes: routes,
  ...overrides,
});

const igwTarget: RouteTarget = {
  kind: "igw",
  label: "internet gateway",
  id: IGW_ID,
};

const natTarget: RouteTarget = {
  kind: "nat",
  label: "NAT gateway",
  id: NAT_ID,
};

describe("route table classification", () => {
  it("classifies supported and unsupported target fields", () => {
    expect(describeRouteTarget(igwRoute())).toEqual(igwTarget);
    expect(describeRouteTarget(natRoute())).toEqual(natTarget);

    const unsupported: ReadonlyArray<{
      readonly route: RouteRecord;
      readonly label: string;
      readonly id: string;
    }> = [
      {
        route: { GatewayId: "vgw-0123456789abcdef0" },
        label: "gateway",
        id: "vgw-0123456789abcdef0",
      },
      {
        route: { NatGatewayId: "ngw-0123456789abcdef0" },
        label: "NAT gateway",
        id: "ngw-0123456789abcdef0",
      },
      {
        route: { TransitGatewayId: "tgw-0123456789abcdef0" },
        label: "transit gateway",
        id: "tgw-0123456789abcdef0",
      },
      {
        route: { InstanceId: "i-0123456789abcdef0" },
        label: "instance",
        id: "i-0123456789abcdef0",
      },
      {
        route: { NetworkInterfaceId: "eni-0123456789abcdef0" },
        label: "network interface",
        id: "eni-0123456789abcdef0",
      },
      {
        route: { VpcPeeringConnectionId: "pcx-0123456789abcdef0" },
        label: "VPC peering connection",
        id: "pcx-0123456789abcdef0",
      },
      {
        route: { EgressOnlyInternetGatewayId: "eigw-0123456789abcdef0" },
        label: "egress-only internet gateway",
        id: "eigw-0123456789abcdef0",
      },
      {
        route: { CarrierGatewayId: "cagw-0123456789abcdef0" },
        label: "carrier gateway",
        id: "cagw-0123456789abcdef0",
      },
      {
        route: { LocalGatewayId: "lgw-0123456789abcdef0" },
        label: "local gateway",
        id: "lgw-0123456789abcdef0",
      },
      {
        route: {
          CoreNetworkArn: "arn:aws:networkmanager::123:core-network/core",
        },
        label: "core network",
        id: "arn:aws:networkmanager::123:core-network/core",
      },
    ];
    for (const { route, label, id } of unsupported) {
      expect(describeRouteTarget(route)).toEqual({
        kind: undefined,
        label,
        id,
      });
    }
    expect(describeRouteTarget({ State: "active" })).toEqual({
      kind: undefined,
      label: "unknown target",
      id: "unknown",
    });
  });

  it("selects an active internet gateway over a NAT gateway and skips inactive routes", () => {
    const preferred = selectDefaultRoute(
      routeTable([natRoute(), igwRoute()]),
      SUBNET_ID,
    );
    expect(preferred).toEqual({ kind: "igw", target: igwTarget });

    const fallback = selectDefaultRoute(
      routeTable([igwRoute({ State: "blackhole" }), natRoute()]),
      SUBNET_ID,
    );
    expect(fallback).toEqual({ kind: "nat", target: natTarget });
  });

  it("rejects missing route tables, missing default routes, and non-active or unsupported targets", () => {
    expect(() => selectDefaultRoute(undefined, SUBNET_ID)).toThrow(
      /has no route table with an active IPv4 0\.0\.0\.0\/0/,
    );
    expect(() =>
      selectDefaultRoute(
        routeTable([
          {
            DestinationCidrBlock: "10.0.0.0/16",
            GatewayId: "local",
            State: "active",
          },
        ]),
        SUBNET_ID,
      ),
    ).toThrow(/no IPv4 default route 0\.0\.0\.0\/0/);
    expect(() =>
      selectDefaultRoute(
        routeTable([igwRoute({ State: "blackhole" })]),
        SUBNET_ID,
      ),
    ).toThrow(
      /default route 0\.0\.0\.0\/0 to internet gateway "igw-0123456789abcdef0" is not active \(state: blackhole\)/,
    );
    expect(() =>
      selectDefaultRoute(
        routeTable([
          { DestinationCidrBlock: DEFAULT_ROUTE_CIDR, GatewayId: IGW_ID },
        ]),
        SUBNET_ID,
      ),
    ).toThrow(/not active \(state: missing\)/);
    expect(() =>
      selectDefaultRoute(
        routeTable([
          {
            DestinationCidrBlock: DEFAULT_ROUTE_CIDR,
            TransitGatewayId: "tgw-0123456789abcdef0",
            State: "active",
          },
        ]),
        SUBNET_ID,
      ),
    ).toThrow(/targets unsupported transit gateway "tgw-0123456789abcdef0"/);
  });

  it("selects the explicit association, then the main table, then a sole table", () => {
    const explicit: ClassifiedRoute = {
      kind: "nat",
      target: natTarget,
    };
    const explicitTable = routeTable([natRoute()], {
      RouteTableId: "rtb-explicit",
    });
    const mainTable = routeTable([igwRoute()], {
      RouteTableId: "rtb-main",
      Associations: [{ Main: true }],
    });
    expect(
      activeRouteTableFor([mainTable, explicitTable], SUBNET_ID, VPC_ID),
    ).toBe(explicitTable);
    expect(activeRouteTableFor([mainTable], SUBNET_ID, VPC_ID)).toBe(mainTable);
    const soleTable = routeTable([igwRoute()], {
      Associations: [{ SubnetId: "subnet-0ffffffffffffffff" }],
    });
    expect(activeRouteTableFor([soleTable], SUBNET_ID, VPC_ID)).toBe(soleTable);
    expect(
      activeRouteTableFor(
        [
          mainTable,
          routeTable([igwRoute()], {
            Associations: [{ SubnetId: "subnet-0ffffffffffffffff" }],
          }),
        ],
        SUBNET_ID,
        VPC_ID,
      ),
    ).toBe(mainTable);
    expect(selectDefaultRoute(explicitTable, SUBNET_ID)).toEqual(explicit);
  });

  it("returns no route table when multiple tables lack an explicit or main association", () => {
    const tableA = routeTable([igwRoute()], {
      RouteTableId: "rtb-a",
      Associations: [],
    });
    const tableB = routeTable([igwRoute()], {
      RouteTableId: "rtb-b",
      Associations: [],
    });
    expect(activeRouteTableFor([tableA, tableB], SUBNET_ID, VPC_ID)).toBe(
      undefined,
    );
  });
});
