import {
  DescribeInstanceTypeOfferingsCommand,
  DescribeNatGatewaysCommand,
  DescribeRouteTablesCommand,
  DescribeSubnetsCommand,
  DescribeVpcsCommand,
  type Route,
  type Subnet,
} from "@aws-sdk/client-ec2";
import { describe, expect, it } from "vitest";
import {
  resolveStackNetwork,
  type Ec2ClientLike,
  type Ec2Command,
  type Ec2Response,
} from "../../lib/stack/network.ts";

const REGION = "eu-west-2";
const INSTANCE_TYPE = "t3.medium";
const VPC_ID = "vpc-0123456789abcdef0";
const SUBNET_ID = "subnet-0123456789abcdef0";
const MISSING_SUBNET_ID = "subnet-0ffffffffffffffff";
const AZ = "eu-west-2a";
const IGW_ID = "igw-0123456789abcdef0";
const NAT_GATEWAY_ID = "nat-0123456789abcdef0";

interface FakeClient extends Ec2ClientLike {
  readonly commands: Ec2Command[];
}

const createClient = (subnets: readonly Subnet[], route: Route): FakeClient => {
  const commands: Ec2Command[] = [];
  return {
    commands,
    async send(command: Ec2Command): Promise<Ec2Response> {
      commands.push(command);
      if (command instanceof DescribeSubnetsCommand) {
        const ids = command.input.SubnetIds ?? [];
        return {
          Subnets: subnets.filter(
            (entry) =>
              entry.SubnetId !== undefined && ids.includes(entry.SubnetId),
          ),
        };
      }
      if (command instanceof DescribeRouteTablesCommand) {
        return {
          RouteTables: [
            {
              VpcId: VPC_ID,
              Associations: [{ SubnetId: SUBNET_ID, Main: false }],
              Routes: [route],
            },
          ],
        };
      }
      if (command instanceof DescribeNatGatewaysCommand) {
        return {
          NatGateways: [{ NatGatewayId: NAT_GATEWAY_ID, SubnetId: SUBNET_ID }],
        };
      }
      if (command instanceof DescribeInstanceTypeOfferingsCommand) {
        return {
          InstanceTypeOfferings: [
            { InstanceType: INSTANCE_TYPE, Location: AZ },
          ],
        };
      }
      throw new Error(
        command instanceof DescribeVpcsCommand
          ? "Unexpected DescribeVpcsCommand in explicit-subnet wiring test"
          : "Unexpected EC2 command in fake client",
      );
    },
  };
};

const subnet: Subnet = {
  SubnetId: SUBNET_ID,
  VpcId: VPC_ID,
  AvailabilityZone: AZ,
  State: "available",
};

const igwRoute: Route = {
  DestinationCidrBlock: "0.0.0.0/0",
  GatewayId: IGW_ID,
  State: "active",
};

const natRoute: Route = {
  DestinationCidrBlock: "0.0.0.0/0",
  NatGatewayId: NAT_GATEWAY_ID,
  State: "active",
};

describe("resolveStackNetwork wiring", () => {
  it("forwards subnetId and instanceType for an explicit IGW subnet", async () => {
    const client = createClient([subnet], igwRoute);
    const result = await resolveStackNetwork(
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
    const offeringCommand = client.commands.find(
      (command) => command instanceof DescribeInstanceTypeOfferingsCommand,
    );
    expect(offeringCommand).toBeInstanceOf(
      DescribeInstanceTypeOfferingsCommand,
    );
    if (offeringCommand instanceof DescribeInstanceTypeOfferingsCommand) {
      expect(offeringCommand.input.Filters).toContainEqual({
        Name: "instance-type",
        Values: [INSTANCE_TYPE],
      });
    }
  });

  it("forwards region and subnetId when an explicit subnet is missing", async () => {
    const client = createClient([], igwRoute);
    await expect(
      resolveStackNetwork(
        {
          region: REGION,
          subnetId: MISSING_SUBNET_ID,
          instanceType: INSTANCE_TYPE,
          exposure: "caddy",
        },
        { client },
      ),
    ).rejects.toThrow(
      /Subnet "subnet-0ffffffffffffffff" was not found in region "eu-west-2"/,
    );
  });

  it("forwards exposure so Caddy rejects NAT while Tailscale resolves it", async () => {
    const caddyClient = createClient([subnet], natRoute);
    await expect(
      resolveStackNetwork(
        {
          region: REGION,
          subnetId: SUBNET_ID,
          instanceType: INSTANCE_TYPE,
          exposure: "caddy",
        },
        { client: caddyClient },
      ),
    ).rejects.toThrow(
      /exposure "caddy" requires a public internet-gateway subnet/,
    );
    expect(
      caddyClient.commands.some(
        (command) => command instanceof DescribeNatGatewaysCommand,
      ),
    ).toBe(false);

    const tailscaleClient = createClient([subnet], natRoute);
    const result = await resolveStackNetwork(
      {
        region: REGION,
        subnetId: SUBNET_ID,
        instanceType: INSTANCE_TYPE,
        exposure: "tailscale",
      },
      { client: tailscaleClient },
    );
    expect(result).toEqual({
      vpcId: VPC_ID,
      subnetId: SUBNET_ID,
      availabilityZone: AZ,
      egressKind: "nat",
    });
    expect(
      tailscaleClient.commands.some(
        (command) => command instanceof DescribeNatGatewaysCommand,
      ),
    ).toBe(true);
  });
});
