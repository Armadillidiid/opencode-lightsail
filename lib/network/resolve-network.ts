import {
  DescribeInstanceTypeOfferingsCommand,
  DescribeRouteTablesCommand,
  DescribeSubnetsCommand,
  DescribeVpcBlockPublicAccessExclusionsCommand,
  DescribeVpcBlockPublicAccessOptionsCommand,
  DescribeVpcsCommand,
  EC2Client,
  type InstanceTypeOffering,
  type Route,
  type RouteTable,
  type Subnet,
  type Vpc,
  type VpcBlockPublicAccessExclusion,
  type VpcBlockPublicAccessOptions,
} from "@aws-sdk/client-ec2";

/** EC2 commands sent by the existing-network resolver. */
export type Ec2Command =
  | DescribeVpcsCommand
  | DescribeSubnetsCommand
  | DescribeRouteTablesCommand
  | DescribeInstanceTypeOfferingsCommand
  | DescribeVpcBlockPublicAccessOptionsCommand
  | DescribeVpcBlockPublicAccessExclusionsCommand;

/** The subset of EC2 responses the resolver reads. */
export interface Ec2Response {
  readonly Vpcs?: readonly Vpc[] | undefined;
  readonly Subnets?: readonly Subnet[] | undefined;
  readonly RouteTables?: readonly RouteTable[] | undefined;
  readonly InstanceTypeOfferings?: readonly InstanceTypeOffering[] | undefined;
  readonly VpcBlockPublicAccessOptions?:
    | VpcBlockPublicAccessOptions
    | undefined;
  readonly VpcBlockPublicAccessExclusions?:
    | readonly VpcBlockPublicAccessExclusion[]
    | undefined;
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
  /** Injectable EC2 client; defaults to a regional EC2Client. */
  readonly client?: Ec2ClientLike;
  /** Alias for client for callers that name the dependency explicitly. */
  readonly ec2Client?: Ec2ClientLike;
}

export interface ResolveNetworkDeps {
  readonly client?: Ec2ClientLike;
}

const isClientLike = (value: unknown): value is Ec2ClientLike =>
  typeof value === "object" &&
  value !== null &&
  "send" in value &&
  typeof value.send === "function";

export interface ResolvedNetwork {
  readonly vpcId: string;
  readonly subnetId: string;
  readonly availabilityZone: string;
}

const AWS_AVAILABLE_STATE = "available";
const DEFAULT_ROUTE_CIDR = "0.0.0.0/0";
const INTERNET_GATEWAY_PREFIX = "igw-";
const ACTIVE_EXCLUSION_STATES = new Set(["create-complete", "update-complete"]);

const normalizeRegion = (region: string): string => {
  const trimmed = region.trim();
  if (trimmed.length === 0) {
    throw new Error('EC2 network resolution requires a non-empty "region"');
  }
  return trimmed;
};

const createDefaultClient = (region: string): Ec2ClientLike => {
  const ec2 = new EC2Client({ region });
  return {
    send: async (command) => {
      const response = await ec2.send(command);
      return response;
    },
  };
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

const validateDefaultRoute = (
  routeTable: RouteTable | undefined,
  subnetId: string,
): void => {
  if (routeTable === undefined) {
    throw new Error(
      `Subnet "${subnetId}" has no route table with an active IPv4 ${DEFAULT_ROUTE_CIDR} route to an internet gateway`,
    );
  }
  const defaultRoutes = (routeTable.Routes ?? []).filter(
    (route) => route.DestinationCidrBlock === DEFAULT_ROUTE_CIDR,
  );
  if (defaultRoutes.length === 0) {
    throw new Error(
      `Subnet "${subnetId}" has no IPv4 default route ${DEFAULT_ROUTE_CIDR} to an internet gateway`,
    );
  }

  const isActive = (route: Route): boolean =>
    route.State === undefined || route.State === "active";
  const isInternetGatewayRoute = (route: Route): boolean =>
    typeof route.GatewayId === "string" &&
    route.GatewayId.startsWith(INTERNET_GATEWAY_PREFIX);

  if (
    defaultRoutes.some(
      (route) => isActive(route) && isInternetGatewayRoute(route),
    )
  ) {
    return;
  }

  const inactiveInternetGateway = defaultRoutes.find(
    (route) => isInternetGatewayRoute(route) && !isActive(route),
  );
  if (inactiveInternetGateway !== undefined) {
    throw new Error(
      `Subnet "${subnetId}" default route ${DEFAULT_ROUTE_CIDR} to internet gateway "${
        inactiveInternetGateway.GatewayId ?? "unknown"
      }" is not active (state: ${inactiveInternetGateway.State ?? "unknown"})`,
    );
  }

  const natRoute = defaultRoutes.find(
    (route) =>
      route.NatGatewayId !== undefined ||
      route.InstanceId !== undefined ||
      route.TransitGatewayId !== undefined,
  );
  if (natRoute !== undefined) {
    throw new Error(
      `Subnet "${subnetId}" default route ${DEFAULT_ROUTE_CIDR} targets a NAT or non-internet-gateway target instead of an internet gateway; a public subnet with an active IGW route is required`,
    );
  }

  const inactiveRoute = defaultRoutes.find((route) => !isActive(route));
  if (inactiveRoute !== undefined) {
    throw new Error(
      `Subnet "${subnetId}" default route ${DEFAULT_ROUTE_CIDR} is not active (state: ${
        inactiveRoute.State ?? "unknown"
      })`,
    );
  }

  throw new Error(
    `Subnet "${subnetId}" default route ${DEFAULT_ROUTE_CIDR} does not target an internet gateway; a public subnet with an active IGW route is required`,
  );
};

interface BlockPublicAccessState {
  readonly mode: string;
  readonly exclusions: readonly VpcBlockPublicAccessExclusion[];
}

const describeBlockPublicAccess = async (
  client: Ec2ClientLike,
  vpc: Vpc | undefined,
): Promise<BlockPublicAccessState> => {
  let mode = vpc?.BlockPublicAccessStates?.InternetGatewayBlockMode;
  if (mode === undefined) {
    const options = await client.send(
      new DescribeVpcBlockPublicAccessOptionsCommand({}),
    );
    mode =
      options.VpcBlockPublicAccessOptions?.InternetGatewayBlockMode ?? "off";
  }
  if (mode === "off") {
    return { mode, exclusions: [] };
  }
  const exclusionsResponse = await client.send(
    new DescribeVpcBlockPublicAccessExclusionsCommand({}),
  );
  return {
    mode,
    exclusions: exclusionsResponse.VpcBlockPublicAccessExclusions ?? [],
  };
};

const validateBlockPublicAccess = (
  state: BlockPublicAccessState,
  vpcId: string,
  subnetId: string,
): void => {
  if (state.mode === "off") return;
  const allowed = state.exclusions.some((exclusion) => {
    if (exclusion.InternetGatewayExclusionMode !== "allow-bidirectional") {
      return false;
    }
    if (
      exclusion.State !== undefined &&
      !ACTIVE_EXCLUSION_STATES.has(exclusion.State)
    ) {
      return false;
    }
    const arn = exclusion.ResourceArn ?? "";
    return arn.endsWith(`subnet/${subnetId}`) || arn.endsWith(`vpc/${vpcId}`);
  });
  if (!allowed) {
    throw new Error(
      `VPC Block Public Access blocks subnet "${subnetId}" in VPC "${vpcId}" (mode: ${state.mode}); add an allow-bidirectional exclusion for the subnet or VPC, or disable VPC Block Public Access`,
    );
  }
};

const validateInstanceTypeOffering = async (
  client: Ec2ClientLike,
  availabilityZone: string,
  instanceType: string,
): Promise<void> => {
  const response = await client.send(
    new DescribeInstanceTypeOfferingsCommand({
      LocationType: "availability-zone",
      Filters: [
        { Name: "location", Values: [availabilityZone] },
        { Name: "instance-type", Values: [instanceType] },
      ],
    }),
  );
  const offered = (response.InstanceTypeOfferings ?? []).some(
    (offering) =>
      (offering.InstanceType === undefined ||
        offering.InstanceType === instanceType) &&
      (offering.Location === undefined ||
        offering.Location === availabilityZone),
  );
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

const validateSubnetBasics = (subnet: Subnet, region: string): void => {
  if (subnet.SubnetId === undefined || subnet.VpcId === undefined) {
    throw new Error(
      `Subnet in region "${region}" is missing SubnetId or VpcId`,
    );
  }
  if (subnet.State !== undefined && subnet.State !== AWS_AVAILABLE_STATE) {
    throw new Error(
      `Subnet "${subnet.SubnetId}" is not available (state: ${subnet.State})`,
    );
  }
  if (
    subnet.AvailabilityZone === undefined ||
    subnet.AvailabilityZone.length === 0
  ) {
    throw new Error(
      `Subnet "${subnet.SubnetId}" does not report an Availability Zone`,
    );
  }
};

const validateSubnet = async (
  client: Ec2ClientLike,
  subnet: Subnet,
  routeTables: readonly RouteTable[],
  blockPublicAccess: BlockPublicAccessState,
  instanceType: string,
): Promise<ResolvedNetwork> => {
  const {
    SubnetId: subnetId,
    VpcId: vpcId,
    AvailabilityZone: availabilityZone,
  } = subnet;
  if (
    subnetId === undefined ||
    vpcId === undefined ||
    availabilityZone === undefined
  ) {
    throw new Error("Subnet is missing required identifiers after validation");
  }
  const routeTable = activeRouteTableFor(routeTables, subnetId, vpcId);
  validateDefaultRoute(routeTable, subnetId);
  validateBlockPublicAccess(blockPublicAccess, vpcId, subnetId);
  await validateInstanceTypeOffering(client, availabilityZone, instanceType);
  return { vpcId, subnetId, availabilityZone };
};

/**
 * Resolves an existing public IPv4 subnet in the target region.
 *
 * Selection order: explicit subnetId, then the region's default VPC, then the
 * region's only VPC. Fails clearly for zero or ambiguous VPCs without subnetId.
 * Validates that the subnet exists and is available, has an active IPv4
 * 0.0.0.0/0 route to an internet gateway (NAT-only routes are rejected), its
 * Availability Zone offers instanceType, and VPC Block Public Access does not
 * block public traffic to it. Creates no VPC/subnet/IGW/NAT resources.
 */
export const resolveNetwork = async (
  input: ResolveNetworkInput,
  deps: ResolveNetworkDeps | Ec2ClientLike = {},
): Promise<ResolvedNetwork> => {
  const region = normalizeRegion(input.region);
  const providedClient =
    input.client ??
    input.ec2Client ??
    (isClientLike(deps) ? deps : deps.client);
  const client = providedClient ?? createDefaultClient(region);

  if (input.subnetId !== undefined) {
    const subnet = await describeExplicitSubnet(client, region, input.subnetId);
    validateSubnetBasics(subnet, region);
    const vpcId = subnet.VpcId;
    if (vpcId === undefined) {
      throw new Error(
        `Subnet "${input.subnetId}" is missing VpcId in region "${region}"`,
      );
    }
    const [routeTables, blockPublicAccess] = await Promise.all([
      describeRouteTablesForVpc(client, vpcId),
      describeBlockPublicAccess(client, undefined),
    ]);
    return validateSubnet(
      client,
      subnet,
      routeTables,
      blockPublicAccess,
      input.instanceType,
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
  const [routeTables, blockPublicAccess] = await Promise.all([
    describeRouteTablesForVpc(client, vpcId),
    describeBlockPublicAccess(client, vpc),
  ]);
  const failures: string[] = [];
  const sortedSubnets = [...subnets].sort((a, b) =>
    (a.SubnetId ?? "").localeCompare(b.SubnetId ?? ""),
  );
  for (const subnet of sortedSubnets) {
    try {
      validateSubnetBasics(subnet, region);
      return await validateSubnet(
        client,
        subnet,
        routeTables,
        blockPublicAccess,
        input.instanceType,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(message);
    }
  }
  throw new Error(
    `No usable public subnet found in VPC "${vpcId}" in region "${region}":\n${failures
      .map((failure) => `- ${failure}`)
      .join("\n")}`,
  );
};
