import type { ExposureMode } from "../config/types.ts";
import {
  activeRouteTableFor,
  DEFAULT_ROUTE_CIDR,
  selectDefaultRoute,
  type ClassifiedRoute,
  type EgressKind,
  type RouteTableRecord,
} from "./route-table.ts";

const AWS_AVAILABLE_STATE = "available";

export interface SubnetBlockPublicAccess {
  readonly InternetGatewayBlockMode?: string | undefined;
}

/** Minimal subnet fields read by network policy validation. */
export interface SubnetRecord {
  readonly SubnetId?: string | undefined;
  readonly VpcId?: string | undefined;
  readonly AvailabilityZone?: string | undefined;
  readonly State?: string | undefined;
  readonly BlockPublicAccessStates?: SubnetBlockPublicAccess | undefined;
}

export interface SubnetIdentity {
  readonly subnet: SubnetRecord;
  readonly subnetId: string;
  readonly vpcId: string;
  readonly availabilityZone: string;
}

export interface ClassifiedSubnetCandidate extends SubnetIdentity {
  readonly route: ClassifiedRoute;
}

export interface ResolvedNetwork {
  readonly vpcId: string;
  readonly subnetId: string;
  readonly availabilityZone: string;
  readonly egressKind: EgressKind;
}

/** Looks up the subnet hosting a NAT gateway for BPA cut-off checks. */
export interface NatGatewaySubnetLookup {
  lookupSubnet(natGatewayId: string): Promise<SubnetRecord | undefined>;
}

export interface CandidateValidationDeps {
  readonly natGatewaySubnet: NatGatewaySubnetLookup;
  readonly instanceTypeOffered: (availabilityZone: string) => Promise<boolean>;
}

export const readSubnetIdentity = (
  subnet: SubnetRecord,
  region: string,
): SubnetIdentity => {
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

export const validateExposureCompatibility = (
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

export const validateIgwBlockPublicAccess = (
  subnet: SubnetRecord,
  vpcId: string,
): void => {
  const subnetId = subnet.SubnetId ?? "unknown";
  const mode = subnet.BlockPublicAccessStates?.InternetGatewayBlockMode;
  if (mode !== "block-ingress" && mode !== "block-bidirectional") return;
  throw new Error(
    `VPC Block Public Access blocks internet-gateway subnet "${subnetId}" in VPC "${vpcId}" (mode: ${mode}); add an allow-bidirectional exclusion for the subnet or VPC, or disable VPC Block Public Access`,
  );
};

export const validateNatCutoff = async (
  lookup: NatGatewaySubnetLookup,
  route: ClassifiedRoute,
  vpcId: string,
  subnetId: string,
): Promise<void> => {
  if (route.kind !== "nat") return;
  const gatewaySubnet = await lookup.lookupSubnet(route.target.id);
  if (gatewaySubnet === undefined) return;
  const mode = gatewaySubnet.BlockPublicAccessStates?.InternetGatewayBlockMode;
  if (mode !== "block-bidirectional") return;
  const gatewaySubnetId = gatewaySubnet.SubnetId ?? "unknown";
  throw new Error(
    `Subnet "${subnetId}" default route ${DEFAULT_ROUTE_CIDR} targets NAT gateway "${route.target.id}" whose subnet "${gatewaySubnetId}" in VPC "${vpcId}" is blocked by VPC Block Public Access (mode: ${mode}); add an allow-bidirectional exclusion for the NAT gateway subnet or VPC, or disable VPC Block Public Access`,
  );
};

export const classifySubnetCandidate = (
  identity: SubnetIdentity,
  routeTables: readonly RouteTableRecord[],
  exposure: ExposureMode,
): ClassifiedSubnetCandidate => {
  const routeTable = activeRouteTableFor(
    routeTables,
    identity.subnetId,
    identity.vpcId,
  );
  const route = selectDefaultRoute(routeTable, identity.subnetId);
  validateExposureCompatibility(exposure, identity.subnetId, route);
  return { ...identity, route };
};

export const validateCandidate = async (
  candidate: ClassifiedSubnetCandidate,
  instanceType: string,
  deps: CandidateValidationDeps,
): Promise<ResolvedNetwork> => {
  if (candidate.route.kind === "igw") {
    validateIgwBlockPublicAccess(candidate.subnet, candidate.vpcId);
  } else {
    await validateNatCutoff(
      deps.natGatewaySubnet,
      candidate.route,
      candidate.vpcId,
      candidate.subnetId,
    );
  }
  const offered = await deps.instanceTypeOffered(candidate.availabilityZone);
  if (!offered) {
    throw new Error(
      `Availability Zone "${candidate.availabilityZone}" does not offer instance type "${instanceType}"`,
    );
  }
  return {
    vpcId: candidate.vpcId,
    subnetId: candidate.subnetId,
    availabilityZone: candidate.availabilityZone,
    egressKind: candidate.route.kind,
  };
};
