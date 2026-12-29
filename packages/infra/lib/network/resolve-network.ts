import {
  DescribeInstanceTypeOfferingsCommand,
  DescribeNatGatewaysCommand,
  DescribeRouteTablesCommand,
  DescribeSubnetsCommand,
  DescribeVpcsCommand,
  type InstanceTypeOffering,
  type NatGateway,
  type Route,
  type RouteTable,
  type Subnet,
  type Vpc,
} from "@aws-sdk/client-ec2";
import type { ExposureMode } from "../config/types.ts";

/** EC2 commands sent by the existing-network resolver. */
export type Ec2Command =
  | DescribeVpcsCommand
  | DescribeSubnetsCommand
  | DescribeRouteTablesCommand
  | DescribeInstanceTypeOfferingsCommand
  | DescribeNatGatewaysCommand;

/** The subset of EC2 responses the resolver reads. */
export interface Ec2Response {
  readonly Vpcs?: readonly Vpc[] | undefined;
  readonly Subnets?: readonly Subnet[] | undefined;
  readonly RouteTables?: readonly RouteTable[] | undefined;
  readonly InstanceTypeOfferings?: readonly InstanceTypeOffering[] | undefined;
  readonly NatGateways?: readonly NatGateway[] | undefined;
  readonly NextToken?: string | undefined;
}

/** Minimal injectable EC2 client contract used by tests and callers. */
export interface Ec2ClientLike {
  send(command: Ec2Command): Promise<Ec2Response>;
}

export interface ResolveNetworkInput {
  readonly region: string;
  readonly subnetId?: string;
  readonly instanceType: string;
  readonly exposure: ExposureMode;
}

export interface ResolveNetworkDeps {
  readonly client: Ec2ClientLike;
}

export type EgressKind = "igw" | "nat";

export interface ResolvedNetwork {
  readonly vpcId: string;
  readonly subnetId: string;
  readonly availabilityZone: string;
  readonly egressKind: EgressKind;
}

const AWS_AVAILABLE_STATE = "available";
const DEFAULT_ROUTE_CIDR = "0.0.0.0/0";
const INTERNET_GATEWAY_PREFIX = "igw-";
const NAT_GATEWAY_PREFIX = "nat-";

const normalizeRegion = (region: string): string => {
  const trimmed = region.trim();
  if (trimmed.length === 0) {
    throw new Error('EC2 network resolution requires a non-empty "region"');
  }
  return trimmed;
};

const activeRouteTableFor = (
  routeTables: readonly RouteTable[],
  subnetId: string,
  vpcId: string,
): RouteTable | undefined => {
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

interface RouteTarget {
  readonly kind: EgressKind | undefined;
  readonly label: string;
  readonly id: string;
}

interface ClassifiedRoute {
  readonly kind: EgressKind;
  readonly target: RouteTarget;
}

const describeRouteTarget = (route: Route): RouteTarget => {
  if (typeof route.GatewayId === "string" && route.GatewayId.length > 0) {
    return route.GatewayId.startsWith(INTERNET_GATEWAY_PREFIX)
      ? { kind: "igw", label: "internet gateway", id: route.GatewayId }
      : { kind: undefined, label: "gateway", id: route.GatewayId };
  }
  if (typeof route.NatGatewayId === "string" && route.NatGatewayId.length > 0) {
    return route.NatGatewayId.startsWith(NAT_GATEWAY_PREFIX)
      ? { kind: "nat", label: "NAT gateway", id: route.NatGatewayId }
      : { kind: undefined, label: "NAT gateway", id: route.NatGatewayId };
  }
  if (
    typeof route.TransitGatewayId === "string" &&
    route.TransitGatewayId.length > 0
  ) {
    return {
      kind: undefined,
      label: "transit gateway",
      id: route.TransitGatewayId,
    };
  }
  if (typeof route.InstanceId === "string" && route.InstanceId.length > 0) {
    return { kind: undefined, label: "instance", id: route.InstanceId };
  }
  if (
    typeof route.NetworkInterfaceId === "string" &&
    route.NetworkInterfaceId.length > 0
  ) {
    return {
      kind: undefined,
      label: "network interface",
      id: route.NetworkInterfaceId,
    };
  }
  if (
    typeof route.VpcPeeringConnectionId === "string" &&
    route.VpcPeeringConnectionId.length > 0
  ) {
    return {
      kind: undefined,
      label: "VPC peering connection",
      id: route.VpcPeeringConnectionId,
    };
  }
  if (
    typeof route.EgressOnlyInternetGatewayId === "string" &&
    route.EgressOnlyInternetGatewayId.length > 0
  ) {
    return {
      kind: undefined,
      label: "egress-only internet gateway",
      id: route.EgressOnlyInternetGatewayId,
    };
  }
  if (
    typeof route.CarrierGatewayId === "string" &&
    route.CarrierGatewayId.length > 0
  ) {
    return {
      kind: undefined,
      label: "carrier gateway",
      id: route.CarrierGatewayId,
    };
  }
  if (
    typeof route.LocalGatewayId === "string" &&
    route.LocalGatewayId.length > 0
  ) {
    return {
      kind: undefined,
      label: "local gateway",
      id: route.LocalGatewayId,
    };
  }
  if (
    typeof route.CoreNetworkArn === "string" &&
    route.CoreNetworkArn.length > 0
  ) {
    return {
      kind: undefined,
      label: "core network",
      id: route.CoreNetworkArn,
    };
  }
  return { kind: undefined, label: "unknown target", id: "unknown" };
};

const validateDefaultRoute = (
  routeTable: RouteTable | undefined,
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
    readonly route: Route;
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

const validateExposureCompatibility = (
  exposure: ExposureMode,
  subnetId: string,
  route: ClassifiedRoute,
): void => {
  if (exposure === "caddy" && route.kind === "nat") {
    throw new Error(
      `Subnet "${subnetId}" default route ${DEFAULT_ROUTE_CIDR} targets NAT gateway "${route.target.id}"; exposure "caddy" requires a public internet-gateway subnet. Use exposure "tailscale" to deploy in a NAT-routed subnet`,
    );
  }
};

const validateIgwBlockPublicAccess = (subnet: Subnet, vpcId: string): void => {
  const subnetId = subnet.SubnetId ?? "unknown";
  const mode = subnet.BlockPublicAccessStates?.InternetGatewayBlockMode;
  if (mode !== "block-ingress" && mode !== "block-bidirectional") return;
  throw new Error(
    `VPC Block Public Access blocks internet-gateway subnet "${subnetId}" in VPC "${vpcId}" (mode: ${mode}); add an allow-bidirectional exclusion for the subnet or VPC, or disable VPC Block Public Access`,
  );
};

interface NatCutoffState {
  readonly subnetsById: Map<string, Subnet>;
  readonly gatewaySubnetsById: Map<string, Subnet | null>;
}

const createNatCutoffState = (subnets: readonly Subnet[]): NatCutoffState => {
  const subnetsById = new Map<string, Subnet>();
  for (const subnet of subnets) {
    if (subnet.SubnetId !== undefined) {
      subnetsById.set(subnet.SubnetId, subnet);
    }
  }
  return { subnetsById, gatewaySubnetsById: new Map() };
};

const natGatewaySubnet = async (
  client: Ec2ClientLike,
  natGatewayId: string,
  state: NatCutoffState,
): Promise<Subnet | undefined> => {
  const cached = state.gatewaySubnetsById.get(natGatewayId);
  if (cached !== undefined) return cached ?? undefined;

  let gateway: NatGateway | undefined;
  try {
    const response = await client.send(
      new DescribeNatGatewaysCommand({ NatGatewayIds: [natGatewayId] }),
    );
    gateway = (response.NatGateways ?? []).find(
      (candidate) => candidate.NatGatewayId === natGatewayId,
    );
  } catch {
    // Shared-VPC participants or restricted IAM may be denied
    // ec2:DescribeNatGateways. Match KiroCrew's compatibility behavior and
    // treat the unknown NAT cut-off state as not cut off instead of rejecting
    // an otherwise usable private subnet.
    state.gatewaySubnetsById.set(natGatewayId, null);
    return undefined;
  }
  const gatewaySubnetId = gateway?.SubnetId;
  if (gatewaySubnetId === undefined || gatewaySubnetId.length === 0) {
    state.gatewaySubnetsById.set(natGatewayId, null);
    return undefined;
  }

  let gatewaySubnet = state.subnetsById.get(gatewaySubnetId);
  if (gatewaySubnet === undefined) {
    try {
      const response = await client.send(
        new DescribeSubnetsCommand({ SubnetIds: [gatewaySubnetId] }),
      );
      gatewaySubnet = (response.Subnets ?? []).find(
        (candidate) => candidate.SubnetId === gatewaySubnetId,
      );
    } catch {
      // Treat a missing-subnet lookup failure the same as a denied
      // DescribeNatGateways call: unknown effective state is not cut off.
      gatewaySubnet = undefined;
    }
    if (gatewaySubnet !== undefined) {
      state.subnetsById.set(gatewaySubnetId, gatewaySubnet);
    }
  }
  state.gatewaySubnetsById.set(natGatewayId, gatewaySubnet ?? null);
  return gatewaySubnet;
};

const validateNatCutoff = async (
  client: Ec2ClientLike,
  route: ClassifiedRoute,
  vpcId: string,
  subnetId: string,
  state: NatCutoffState,
): Promise<void> => {
  if (route.kind !== "nat") return;
  const gatewaySubnet = await natGatewaySubnet(client, route.target.id, state);
  if (gatewaySubnet === undefined) return;
  const mode = gatewaySubnet.BlockPublicAccessStates?.InternetGatewayBlockMode;
  if (mode !== "block-bidirectional") return;
  const gatewaySubnetId = gatewaySubnet.SubnetId ?? "unknown";
  throw new Error(
    `Subnet "${subnetId}" default route ${DEFAULT_ROUTE_CIDR} targets NAT gateway "${route.target.id}" whose subnet "${gatewaySubnetId}" in VPC "${vpcId}" is blocked by VPC Block Public Access (mode: ${mode}); add an allow-bidirectional exclusion for the NAT gateway subnet or VPC, or disable VPC Block Public Access`,
  );
};

const queryInstanceTypeOffering = async (
  client: Ec2ClientLike,
  availabilityZone: string,
  instanceType: string,
): Promise<boolean> => {
  const response = await client.send(
    new DescribeInstanceTypeOfferingsCommand({
      LocationType: "availability-zone",
      Filters: [
        { Name: "location", Values: [availabilityZone] },
        { Name: "instance-type", Values: [instanceType] },
      ],
    }),
  );
  return (response.InstanceTypeOfferings ?? []).some(
    (offering) =>
      (offering.InstanceType === undefined ||
        offering.InstanceType === instanceType) &&
      (offering.Location === undefined ||
        offering.Location === availabilityZone),
  );
};

const validateInstanceTypeOffering = async (
  client: Ec2ClientLike,
  availabilityZone: string,
  instanceType: string,
  cache: Map<string, boolean>,
): Promise<void> => {
  let offered = cache.get(availabilityZone);
  if (offered === undefined) {
    offered = await queryInstanceTypeOffering(
      client,
      availabilityZone,
      instanceType,
    );
    cache.set(availabilityZone, offered);
  }
  if (!offered) {
    throw new Error(
      `Availability Zone "${availabilityZone}" does not offer instance type "${instanceType}"`,
    );
  }
};

const describeSubnetsForVpc = async (
  client: Ec2ClientLike,
  vpcId: string,
): Promise<readonly Subnet[]> => {
  const response = await client.send(
    new DescribeSubnetsCommand({
      Filters: [{ Name: "vpc-id", Values: [vpcId] }],
    }),
  );
  return response.Subnets ?? [];
};

const describeRouteTablesForVpc = async (
  client: Ec2ClientLike,
  vpcId: string,
): Promise<readonly RouteTable[]> => {
  const response = await client.send(
    new DescribeRouteTablesCommand({
      Filters: [{ Name: "vpc-id", Values: [vpcId] }],
    }),
  );
  return response.RouteTables ?? [];
};

const describeExplicitSubnet = async (
  client: Ec2ClientLike,
  region: string,
  subnetId: string,
): Promise<Subnet> => {
  const response = await client.send(
    new DescribeSubnetsCommand({ SubnetIds: [subnetId] }),
  );
  const subnet = (response.Subnets ?? []).find(
    (candidate) => candidate.SubnetId === subnetId,
  );
  if (subnet === undefined) {
    throw new Error(`Subnet "${subnetId}" was not found in region "${region}"`);
  }
  return subnet;
};

const resolveVpc = async (
  client: Ec2ClientLike,
  region: string,
): Promise<Vpc> => {
  const response = await client.send(new DescribeVpcsCommand({}));
  const vpcs = response.Vpcs ?? [];
  if (vpcs.length === 0) {
    throw new Error(
      `No VPC found in region "${region}"; specify "subnetId" to select an existing subnet`,
    );
  }
  const defaultVpcs = vpcs.filter((vpc) => vpc.IsDefault === true);
  if (defaultVpcs.length > 0) {
    const defaultVpc = defaultVpcs[0];
    if (defaultVpc.VpcId === undefined) {
      throw new Error(`Default VPC in region "${region}" is missing VpcId`);
    }
    return defaultVpc;
  }
  if (vpcs.length > 1) {
    const ids = vpcs
      .map((vpc) => vpc.VpcId ?? "unknown")
      .sort()
      .join(", ");
    throw new Error(
      `Multiple VPCs found in region "${region}" (${ids}) and no default VPC; specify "subnetId" to select an existing subnet`,
    );
  }
  const onlyVpc = vpcs[0];
  if (onlyVpc.VpcId === undefined) {
    throw new Error(`VPC in region "${region}" is missing VpcId`);
  }
  return onlyVpc;
};

interface SubnetIdentity {
  readonly subnet: Subnet;
  readonly subnetId: string;
  readonly vpcId: string;
  readonly availabilityZone: string;
}

const readSubnetIdentity = (subnet: Subnet, region: string): SubnetIdentity => {
  const {
    SubnetId: subnetId,
    VpcId: vpcId,
    AvailabilityZone: availabilityZone,
  } = subnet;
  if (subnetId === undefined || vpcId === undefined) {
    throw new Error(
      `Subnet in region "${region}" is missing SubnetId or VpcId`,
    );
  }
  if (subnet.State !== undefined && subnet.State !== AWS_AVAILABLE_STATE) {
    throw new Error(
      `Subnet "${subnetId}" is not available (state: ${subnet.State})`,
    );
  }
  if (availabilityZone === undefined || availabilityZone.length === 0) {
    throw new Error(
      `Subnet "${subnetId}" does not report an Availability Zone`,
    );
  }
  return { subnet, subnetId, vpcId, availabilityZone };
};

interface ClassifiedSubnetCandidate extends SubnetIdentity {
  readonly route: ClassifiedRoute;
}

const classifySubnetCandidate = (
  identity: SubnetIdentity,
  routeTables: readonly RouteTable[],
  exposure: ExposureMode,
): ClassifiedSubnetCandidate => {
  const routeTable = activeRouteTableFor(
    routeTables,
    identity.subnetId,
    identity.vpcId,
  );
  const route = validateDefaultRoute(routeTable, identity.subnetId);
  validateExposureCompatibility(exposure, identity.subnetId, route);
  return { ...identity, route };
};

const egressRank = (kind: EgressKind): number => (kind === "igw" ? 0 : 1);

const compareCandidates = (
  left: ClassifiedSubnetCandidate,
  right: ClassifiedSubnetCandidate,
): number =>
  egressRank(left.route.kind) - egressRank(right.route.kind) ||
  left.subnetId.localeCompare(right.subnetId);

const validateCandidate = async (
  client: Ec2ClientLike,
  candidate: ClassifiedSubnetCandidate,
  natState: NatCutoffState,
  instanceType: string,
  offeringCache: Map<string, boolean>,
): Promise<ResolvedNetwork> => {
  if (candidate.route.kind === "igw") {
    validateIgwBlockPublicAccess(candidate.subnet, candidate.vpcId);
  } else {
    await validateNatCutoff(
      client,
      candidate.route,
      candidate.vpcId,
      candidate.subnetId,
      natState,
    );
  }
  await validateInstanceTypeOffering(
    client,
    candidate.availabilityZone,
    instanceType,
    offeringCache,
  );
  return {
    vpcId: candidate.vpcId,
    subnetId: candidate.subnetId,
    availabilityZone: candidate.availabilityZone,
    egressKind: candidate.route.kind,
  };
};

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Resolves an existing IPv4 subnet in the target region.
 *
 * Selection order: explicit subnetId, then the region's default VPC, then the
 * region's only VPC. Fails clearly for zero or ambiguous VPCs without subnetId.
 * Validates that the subnet exists and is available, has an active IPv4
 * 0.0.0.0/0 route to an internet gateway or NAT gateway, its Availability Zone
 * offers instanceType, and its egress is compatible with the configured
 * exposure. Effective per-subnet Block Public Access state blocks IGW
 * candidates only in block-ingress or block-bidirectional mode; NAT candidates
 * are blocked only when the NAT gateway's subnet is block-bidirectional, and
 * an unavailable NAT gateway lookup is treated as not cut off. Missing state
 * is treated as not blocked. IGW candidates are preferred over NAT candidates
 * with subnet ID as the deterministic tie-break. Creates no VPC/subnet/IGW/NAT
 * resources.
 */
export const resolveNetwork = async (
  input: ResolveNetworkInput,
  deps: ResolveNetworkDeps,
): Promise<ResolvedNetwork> => {
  const region = normalizeRegion(input.region);
  const { client } = deps;

  if (input.subnetId !== undefined) {
    const subnet = await describeExplicitSubnet(client, region, input.subnetId);
    const identity = readSubnetIdentity(subnet, region);
    const routeTables = await describeRouteTablesForVpc(client, identity.vpcId);
    const candidate = classifySubnetCandidate(
      identity,
      routeTables,
      input.exposure,
    );
    return validateCandidate(
      client,
      candidate,
      createNatCutoffState([subnet]),
      input.instanceType,
      new Map(),
    );
  }

  const vpc = await resolveVpc(client, region);
  const vpcId = vpc.VpcId;
  if (vpcId === undefined) {
    throw new Error(`VPC in region "${region}" is missing VpcId`);
  }
  const subnets = (await describeSubnetsForVpc(client, vpcId)).filter(
    (subnet) => subnet.VpcId === undefined || subnet.VpcId === vpcId,
  );
  if (subnets.length === 0) {
    throw new Error(
      `No subnets found in VPC "${vpcId}" in region "${region}"; specify "subnetId" to select an existing subnet`,
    );
  }
  const routeTables = await describeRouteTablesForVpc(client, vpcId);
  const failures: string[] = [];
  const sortedSubnets = [...subnets].sort((a, b) =>
    (a.SubnetId ?? "").localeCompare(b.SubnetId ?? ""),
  );
  const candidates: ClassifiedSubnetCandidate[] = [];
  for (const subnet of sortedSubnets) {
    try {
      const identity = readSubnetIdentity(subnet, region);
      candidates.push(
        classifySubnetCandidate(identity, routeTables, input.exposure),
      );
    } catch (error) {
      failures.push(errorMessage(error));
    }
  }
  candidates.sort(compareCandidates);
  const natState = createNatCutoffState(subnets);
  const offeringCache = new Map<string, boolean>();
  for (const candidate of candidates) {
    try {
      return await validateCandidate(
        client,
        candidate,
        natState,
        input.instanceType,
        offeringCache,
      );
    } catch (error) {
      failures.push(errorMessage(error));
    }
  }
  const label =
    input.exposure === "caddy"
      ? "No usable internet-gateway subnet found"
      : "No usable subnet found";
  throw new Error(
    `${label} in VPC "${vpcId}" in region "${region}":\n${failures
      .map((failure) => `- ${failure}`)
      .join("\n")}`,
  );
};
