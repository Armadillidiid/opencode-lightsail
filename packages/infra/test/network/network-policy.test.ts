import { describe, expect, it } from "vitest";
import {
  classifySubnetCandidate,
  readSubnetIdentity,
  validateCandidate,
  validateExposureCompatibility,
  validateIgwBlockPublicAccess,
  validateNatCutoff,
  type NatGatewaySubnetLookup,
  type SubnetRecord,
} from "../../lib/network/network-policy.ts";
import type { ClassifiedRoute } from "../../lib/network/route-table.ts";

const AZ = "eu-west-2a";
const IGW_ID = "igw-0123456789abcdef0";
const NAT_ID = "nat-0123456789abcdef0";
const SUBNET_ID = "subnet-0123456789abcdef0";
const VPC_ID = "vpc-0123456789abcdef0";

const subnet = (overrides: Partial<SubnetRecord> = {}): SubnetRecord => ({
  SubnetId: SUBNET_ID,
  VpcId: VPC_ID,
  AvailabilityZone: AZ,
  State: "available",
  ...overrides,
});

const igwRoute: ClassifiedRoute = {
  kind: "igw",
  target: { kind: "igw", label: "internet gateway", id: IGW_ID },
};

const natRoute: ClassifiedRoute = {
  kind: "nat",
  target: { kind: "nat", label: "NAT gateway", id: NAT_ID },
};

const withBpa = (mode: string): Partial<SubnetRecord> => ({
  BlockPublicAccessStates: { InternetGatewayBlockMode: mode },
});

const noGatewayLookup: NatGatewaySubnetLookup = {
  lookupSubnet: async () => undefined,
};

describe("network policy validation", () => {
  it("reads subnet identity and rejects missing fields or non-available state", () => {
    expect(readSubnetIdentity(subnet(), "eu-west-2")).toEqual({
      subnet: subnet(),
      subnetId: SUBNET_ID,
      vpcId: VPC_ID,
      availabilityZone: AZ,
    });
    expect(() => readSubnetIdentity({ VpcId: VPC_ID }, "eu-west-2")).toThrow(
      /missing SubnetId or VpcId/,
    );
    expect(() =>
      readSubnetIdentity({ SubnetId: SUBNET_ID }, "eu-west-2"),
    ).toThrow(/missing SubnetId or VpcId/);
    expect(() =>
      readSubnetIdentity(subnet({ State: "pending" }), "eu-west-2"),
    ).toThrow(
      /Subnet "subnet-0123456789abcdef0" is not available \(state: pending\)/,
    );
    expect(() =>
      readSubnetIdentity(subnet({ AvailabilityZone: undefined }), "eu-west-2"),
    ).toThrow(/does not report an Availability Zone/);
  });

  it("rejects caddy exposure on NAT routes but allows tailscale and IGW", () => {
    expect(() =>
      validateExposureCompatibility("caddy", SUBNET_ID, natRoute),
    ).toThrow(
      /exposure "caddy" requires a public internet-gateway subnet.*Use exposure "tailscale"/,
    );
    expect(() =>
      validateExposureCompatibility("caddy", SUBNET_ID, igwRoute),
    ).not.toThrow();
    expect(() =>
      validateExposureCompatibility("tailscale", SUBNET_ID, natRoute),
    ).not.toThrow();
  });

  it("blocks IGW candidates only in blocking BPA modes", () => {
    for (const mode of ["block-ingress", "block-bidirectional"] as const) {
      expect(() =>
        validateIgwBlockPublicAccess(subnet(withBpa(mode)), VPC_ID),
      ).toThrow(
        new RegExp(
          `VPC Block Public Access blocks internet-gateway subnet "${SUBNET_ID}" in VPC "${VPC_ID}" \\(mode: ${mode}\\)`,
        ),
      );
    }
    for (const state of [
      subnet(withBpa("off")),
      subnet({ BlockPublicAccessStates: {} }),
      subnet(),
    ]) {
      expect(() => validateIgwBlockPublicAccess(state, VPC_ID)).not.toThrow();
    }
  });

  it("checks NAT cut-off only for NAT routes and only rejects block-bidirectional gateway subnets", async () => {
    let lookups = 0;
    const countingLookup: NatGatewaySubnetLookup = {
      lookupSubnet: async () => {
        lookups += 1;
        return undefined;
      },
    };
    await validateNatCutoff(countingLookup, igwRoute, VPC_ID, SUBNET_ID);
    expect(lookups).toBe(0);

    await validateNatCutoff(noGatewayLookup, natRoute, VPC_ID, SUBNET_ID);

    for (const mode of ["block-ingress", "off"]) {
      const lookup: NatGatewaySubnetLookup = {
        lookupSubnet: async () => subnet(withBpa(mode)),
      };
      await validateNatCutoff(lookup, natRoute, VPC_ID, SUBNET_ID);
    }

    const blockedLookup: NatGatewaySubnetLookup = {
      lookupSubnet: async () => subnet(withBpa("block-bidirectional")),
    };
    await expect(
      validateNatCutoff(blockedLookup, natRoute, VPC_ID, SUBNET_ID),
    ).rejects.toThrow(
      new RegExp(
        `Subnet "${SUBNET_ID}" default route 0\\.0\\.0\\.0/0 targets NAT gateway "${NAT_ID}" whose subnet "${SUBNET_ID}" in VPC "${VPC_ID}" is blocked by VPC Block Public Access \\(mode: block-bidirectional\\)`,
      ),
    );
  });

  it("classifies a subnet candidate through route and exposure policy", () => {
    const identity = readSubnetIdentity(subnet(), "eu-west-2");
    const candidate = classifySubnetCandidate(
      identity,
      [
        {
          VpcId: VPC_ID,
          Associations: [{ SubnetId: SUBNET_ID }],
          Routes: [
            {
              DestinationCidrBlock: "0.0.0.0/0",
              NatGatewayId: NAT_ID,
              State: "active",
            },
          ],
        },
      ],
      "tailscale",
    );
    expect(candidate.route).toEqual(natRoute);
    expect(() =>
      classifySubnetCandidate(
        identity,
        [
          {
            VpcId: VPC_ID,
            Associations: [{ SubnetId: SUBNET_ID }],
            Routes: [
              {
                DestinationCidrBlock: "0.0.0.0/0",
                NatGatewayId: NAT_ID,
                State: "active",
              },
            ],
          },
        ],
        "caddy",
      ),
    ).toThrow(/requires a public internet-gateway subnet/);
  });

  it("validates a candidate's BPA, NAT cut-off, and instance offering before resolving", async () => {
    const identity = readSubnetIdentity(subnet(), "eu-west-2");
    const igwCandidate = { ...identity, route: igwRoute };
    let lookups = 0;
    const igwResult = await validateCandidate(igwCandidate, "t3.500", {
      natGatewaySubnet: {
        lookupSubnet: async () => {
          lookups += 1;
          return undefined;
        },
      },
      instanceTypeOffered: async () => true,
    });
    expect(igwResult).toEqual({
      vpcId: VPC_ID,
      subnetId: SUBNET_ID,
      availabilityZone: AZ,
      egressKind: "igw",
    });
    expect(lookups).toBe(0);

    const natCandidate = { ...identity, route: natRoute };
    await expect(
      validateCandidate(natCandidate, "t3.500", {
        natGatewaySubnet: noGatewayLookup,
        instanceTypeOffered: async () => false,
      }),
    ).rejects.toThrow(
      /Availability Zone "eu-west-2a" does not offer instance type "t3.500"/,
    );

    const blockedCandidate = {
      ...identity,
      subnet: subnet(withBpa("block-bidirectional")),
      route: igwRoute,
    };
    await expect(
      validateCandidate(blockedCandidate, "t3.medium", {
        natGatewaySubnet: noGatewayLookup,
        instanceTypeOffered: async () => true,
      }),
    ).rejects.toThrow(/VPC Block Public Access blocks internet-gateway subnet/);
  });
});
