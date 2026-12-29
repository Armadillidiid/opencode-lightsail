/** Whether a subnet reaches the IPv4 internet through an IGW or NAT gateway. */
export type EgressKind = "igw" | "nat";

export const DEFAULT_ROUTE_CIDR = "0.0.0.0/0";

const INTERNET_GATEWAY_PREFIX = "igw-";
const NAT_GATEWAY_PREFIX = "nat-";

/** Minimal IPv4 route fields read by route classification. */
export interface RouteRecord {
  readonly DestinationCidrBlock?: string | undefined;
  readonly GatewayId?: string | undefined;
  readonly NatGatewayId?: string | undefined;
  readonly TransitGatewayId?: string | undefined;
  readonly InstanceId?: string | undefined;
  readonly NetworkInterfaceId?: string | undefined;
  readonly VpcPeeringConnectionId?: string | undefined;
  readonly EgressOnlyInternetGatewayId?: string | undefined;
  readonly CarrierGatewayId?: string | undefined;
  readonly LocalGatewayId?: string | undefined;
  readonly CoreNetworkArn?: string | undefined;
  readonly State?: string | undefined;
}

export interface RouteAssociationRecord {
  readonly SubnetId?: string | undefined;
  readonly Main?: boolean | undefined;
}

/** Minimal route table fields read by route selection. */
export interface RouteTableRecord {
  readonly RouteTableId?: string | undefined;
  readonly VpcId?: string | undefined;
  readonly Associations?: readonly RouteAssociationRecord[] | undefined;
  readonly Routes?: readonly RouteRecord[] | undefined;
}

export interface RouteTarget {
  readonly kind: EgressKind | undefined;
  readonly label: string;
  readonly id: string;
}

export interface ClassifiedRoute {
  readonly kind: EgressKind;
  readonly target: RouteTarget;
}

const nonEmptyString = (value: string | undefined): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

interface RouteTargetRule {
  readonly field: (route: RouteRecord) => string | undefined;
  readonly classify: (id: string) => RouteTarget;
}

const rejectedRouteTarget =
  (label: string) =>
  (id: string): RouteTarget => ({ kind: undefined, label, id });

const ROUTE_TARGET_RULES: readonly RouteTargetRule[] = [
  {
    field: (route) => route.GatewayId,
    classify: (id) =>
      id.startsWith(INTERNET_GATEWAY_PREFIX)
        ? { kind: "igw", label: "internet gateway", id }
        : { kind: undefined, label: "gateway", id },
  },
  {
    field: (route) => route.NatGatewayId,
    classify: (id) =>
      id.startsWith(NAT_GATEWAY_PREFIX)
        ? { kind: "nat", label: "NAT gateway", id }
        : { kind: undefined, label: "NAT gateway", id },
  },
  {
    field: (route) => route.TransitGatewayId,
    classify: rejectedRouteTarget("transit gateway"),
  },
  {
    field: (route) => route.InstanceId,
    classify: rejectedRouteTarget("instance"),
  },
  {
    field: (route) => route.NetworkInterfaceId,
    classify: rejectedRouteTarget("network interface"),
  },
  {
    field: (route) => route.VpcPeeringConnectionId,
    classify: rejectedRouteTarget("VPC peering connection"),
  },
  {
    field: (route) => route.EgressOnlyInternetGatewayId,
    classify: rejectedRouteTarget("egress-only internet gateway"),
  },
  {
    field: (route) => route.CarrierGatewayId,
    classify: rejectedRouteTarget("carrier gateway"),
  },
  {
    field: (route) => route.LocalGatewayId,
    classify: rejectedRouteTarget("local gateway"),
  },
  {
    field: (route) => route.CoreNetworkArn,
    classify: rejectedRouteTarget("core network"),
  },
];

export const describeRouteTarget = (route: RouteRecord): RouteTarget => {
  for (const rule of ROUTE_TARGET_RULES) {
    const id = nonEmptyString(rule.field(route));
    if (id !== undefined) return rule.classify(id);
  }
  return { kind: undefined, label: "unknown target", id: "unknown" };
};

export const activeRouteTableFor = (
  routeTables: readonly RouteTableRecord[],
  subnetId: string,
  vpcId: string,
): RouteTableRecord | undefined => {
  const candidates = routeTables.filter(
    (table) => table.VpcId === undefined || table.VpcId === vpcId,
  );
  const explicit = candidates.find((table) =>
    (table.Associations ?? []).some(
      (association) => association.SubnetId === subnetId,
    ),
  );
  if (explicit !== undefined) return explicit;
  const main = candidates.find((table) =>
    (table.Associations ?? []).some((association) => association.Main === true),
  );
  if (main !== undefined) return main;
  return candidates.length === 1 ? candidates[0] : undefined;
};

/**
 * Validates the effective route table's IPv4 default routes and selects the
 * active route, preferring an internet gateway over a NAT gateway.
 */
export const selectDefaultRoute = (
  routeTable: RouteTableRecord | undefined,
  subnetId: string,
): ClassifiedRoute => {
  if (routeTable === undefined) {
    throw new Error(
      `Subnet "${subnetId}" has no route table with an active IPv4 ${DEFAULT_ROUTE_CIDR} route to an internet gateway or NAT gateway`,
    );
  }
  const defaultRoutes = (routeTable.Routes ?? []).filter(
    (route) => route.DestinationCidrBlock === DEFAULT_ROUTE_CIDR,
  );
  if (defaultRoutes.length === 0) {
    throw new Error(
      `Subnet "${subnetId}" has no IPv4 default route ${DEFAULT_ROUTE_CIDR} to an internet gateway or NAT gateway`,
    );
  }

  const inactiveRoutes: Array<{
    readonly route: RouteRecord;
    readonly target: RouteTarget;
  }> = [];
  const activeRoutes: ClassifiedRoute[] = [];
  const unsupportedActiveRoutes: RouteTarget[] = [];
  for (const route of defaultRoutes) {
    const target = describeRouteTarget(route);
    if (route.State !== "active") {
      inactiveRoutes.push({ route, target });
      continue;
    }
    if (target.kind === undefined) {
      unsupportedActiveRoutes.push(target);
      continue;
    }
    activeRoutes.push({ kind: target.kind, target });
  }

  const activeIgw = activeRoutes.find((route) => route.kind === "igw");
  if (activeIgw !== undefined) return activeIgw;
  const activeNat = activeRoutes.find((route) => route.kind === "nat");
  if (activeNat !== undefined) return activeNat;

  const inactive = inactiveRoutes.at(0);
  if (inactive !== undefined) {
    throw new Error(
      `Subnet "${subnetId}" default route ${DEFAULT_ROUTE_CIDR} to ${inactive.target.label} "${inactive.target.id}" is not active (state: ${inactive.route.State ?? "missing"})`,
    );
  }

  const unsupported = unsupportedActiveRoutes.at(0);
  if (unsupported !== undefined) {
    throw new Error(
      `Subnet "${subnetId}" default route ${DEFAULT_ROUTE_CIDR} targets unsupported ${unsupported.label} "${unsupported.id}"; only an active internet gateway ("igw-") or NAT gateway ("nat-") target is supported`,
    );
  }

  throw new Error(
    `Subnet "${subnetId}" default route ${DEFAULT_ROUTE_CIDR} does not target an internet gateway or NAT gateway`,
  );
};
