import { createHash } from "node:crypto";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DescribeInstanceTypeOfferingsCommand,
  DescribeNatGatewaysCommand,
  DescribeRouteTablesCommand,
  DescribeSubnetsCommand,
  DescribeVpcsCommand,
  type InstanceTypeOffering,
  type RouteTable,
  type Subnet,
  type Vpc,
} from "@aws-sdk/client-ec2";
import { Template } from "aws-cdk-lib/assertions";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildOpenCodeBazookApp } from "@opencode-bazook/infra";
import { AMI_SSM_PARAMETER } from "../../lib/config/constants.ts";
import { loadConfig } from "../../lib/config/load-config.ts";
import type {
  Ec2ClientLike,
  Ec2Command,
  Ec2Response,
} from "../../lib/stack/network.ts";
import { renderBootstrap } from "../../lib/user-data/render.ts";

const TEST_ACCOUNT = "123456789012";
const TEST_REGION = "eu-west-2";
const VPC_ID = "vpc-0123456789abcdef0";
const SUBNET_ID = "subnet-0123456789abcdef0";
const AZ = "eu-west-2a";
const IGW_ID = "igw-0123456789abcdef0";
const NAT_GATEWAY_ID = "nat-0123456789abcdef0";
const AMI_ID = "ami-0123456789abcdef0";
const packageAssetsDir = fileURLToPath(
  new URL("../../assets", import.meta.url),
);

const amiContextKey = (account: string, region: string): string =>
  `ssm:account=${account}:parameterName=${AMI_SSM_PARAMETER}:region=${region}`;

const snapshotEnv = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );

const createFakeClient = (
  egressKind: "igw" | "nat" = "igw",
): Ec2ClientLike & {
  readonly commands: Ec2Command[];
} => {
  const commands: Ec2Command[] = [];
  const vpcs: Vpc[] = [{ VpcId: VPC_ID, IsDefault: true }];
  const subnets: Subnet[] = [
    {
      SubnetId: SUBNET_ID,
      VpcId: VPC_ID,
      AvailabilityZone: AZ,
      State: "available",
    },
  ];
  const routeTables: RouteTable[] = [
    {
      VpcId: VPC_ID,
      Associations: [{ Main: true }],
      Routes: [
        egressKind === "igw"
          ? {
              DestinationCidrBlock: "0.0.0.0/0",
              GatewayId: IGW_ID,
              State: "active",
            }
          : {
              DestinationCidrBlock: "0.0.0.0/0",
              NatGatewayId: NAT_GATEWAY_ID,
              State: "active",
            },
      ],
    },
  ];
  const offerings: InstanceTypeOffering[] = [
    { InstanceType: "t3.medium", Location: AZ },
  ];
  return {
    commands,
    async send(command: Ec2Command): Promise<Ec2Response> {
      commands.push(command);
      if (command instanceof DescribeVpcsCommand) return { Vpcs: vpcs };
      if (command instanceof DescribeSubnetsCommand)
        return { Subnets: subnets };
      if (command instanceof DescribeRouteTablesCommand) {
        return { RouteTables: routeTables };
      }
      if (command instanceof DescribeInstanceTypeOfferingsCommand) {
        return { InstanceTypeOfferings: offerings };
      }
      if (command instanceof DescribeNatGatewaysCommand) {
        return {
          NatGateways: [
            {
              NatGatewayId: NAT_GATEWAY_ID,
              SubnetId: SUBNET_ID,
            },
          ],
        };
      }
      throw new Error("Unexpected EC2 command in fake client");
    },
  };
};

const tempDirs: string[] = [];
const makeTempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

const customAssetsDir = (): string => {
  const dir = makeTempDir("opencode-bazook-assets-");
  cpSync(packageAssetsDir, dir, { recursive: true });
  const bootstrapPath = join(dir, "bootstrap.sh");
  writeFileSync(
    bootstrapPath,
    readFileSync(bootstrapPath, "utf8") + "\n# injected-assets-marker\n",
  );
  return dir;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const userDataStub = (
  stack: Parameters<typeof Template.fromStack>[0],
): string => {
  const template = Template.fromStack(stack);
  const instances = template.findResources("AWS::EC2::Instance");
  const instance: unknown = Object.values(instances)[0];
  const properties =
    isRecord(instance) && isRecord(instance.Properties)
      ? instance.Properties
      : undefined;
  const userData =
    properties !== undefined && isRecord(properties.UserData)
      ? properties.UserData
      : undefined;
  const stub = userData?.["Fn::Base64"];
  if (typeof stub !== "string") {
    throw new Error("Expected EC2 instance UserData stub");
  }
  return stub;
};

afterEach(() => {
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("buildOpenCodeBazookApp", () => {
  it("builds from explicit context, environment, client, assets directory, and output directory without process.env", async () => {
    vi.stubEnv("CDK_DEFAULT_ACCOUNT", undefined);
    vi.stubEnv("CDK_DEFAULT_REGION", undefined);
    const before = snapshotEnv();
    const client = createFakeClient();
    const assetsDir = customAssetsDir();
    const outdir = makeTempDir("opencode-bazook-outdir-");

    const result = await buildOpenCodeBazookApp({
      context: {
        instanceName: "custom-box",
        [amiContextKey(TEST_ACCOUNT, TEST_REGION)]: AMI_ID,
      },
      environment: { account: TEST_ACCOUNT, region: TEST_REGION },
      ec2Client: client,
      assetsDir,
      outdir,
    });

    expect(result.config.instanceName).toBe("custom-box");
    expect(result.config.region).toBe(TEST_REGION);
    expect(result.config.bucketName).toBe(`opencode-bazook-${TEST_ACCOUNT}`);
    expect(result.stack.account).toBe(TEST_ACCOUNT);
    expect(result.stack.region).toBe(TEST_REGION);
    expect(result.network).toEqual({
      vpcId: VPC_ID,
      subnetId: SUBNET_ID,
      availabilityZone: AZ,
      egressKind: "igw",
    });
    expect(client.commands.length).toBeGreaterThan(0);
    expect(result.app.outdir).toBe(outdir);
    expect(
      result.app.node.tryGetContext("@aws-cdk/core:newStyleStackSynthesis"),
    ).toBe(true);
    expect(
      result.app.node.tryGetContext(
        "@aws-cdk/aws-s3:publicAccessBlockedByDefault",
      ),
    ).toBe(true);
    expect(result.app.node.tryGetContext("instanceName")).toBe("custom-box");
    expect(snapshotEnv()).toEqual(before);

    const expectedBootstrap = renderBootstrap(result.config, assetsDir);
    expect(expectedBootstrap).toContain("# injected-assets-marker");
    const expectedSha = createHash("sha256")
      .update(expectedBootstrap, "utf8")
      .digest("hex");
    expect(userDataStub(result.stack)).toContain(
      `BOOTSTRAP_SHA256="${expectedSha}"`,
    );
  });

  it("accepts an explicit resolved config", async () => {
    const environment = { account: TEST_ACCOUNT, region: TEST_REGION };
    const config = loadConfig(() => undefined, {
      CDK_DEFAULT_ACCOUNT: environment.account,
      CDK_DEFAULT_REGION: environment.region,
    });
    const client = createFakeClient();

    const result = await buildOpenCodeBazookApp({
      config,
      context: {
        [amiContextKey(TEST_ACCOUNT, TEST_REGION)]: AMI_ID,
      },
      environment,
      ec2Client: client,
      assetsDir: packageAssetsDir,
    });

    expect(result.config).toBe(config);
    expect(result.stack.stackName).toBe("OpenCodeBazook");
    expect(result.network).toEqual({
      vpcId: VPC_ID,
      subnetId: SUBNET_ID,
      availabilityZone: AZ,
      egressKind: "igw",
    });
    expect(client.commands.length).toBeGreaterThan(0);
  });

  it("builds a Tailscale NAT placement with no Elastic IP and empty PublicIp", async () => {
    const client = createFakeClient("nat");
    const result = await buildOpenCodeBazookApp({
      context: {
        exposure: "tailscale",
        tailscaleHostname: "box.tail1234.ts.net",
        [amiContextKey(TEST_ACCOUNT, TEST_REGION)]: AMI_ID,
      },
      environment: { account: TEST_ACCOUNT, region: TEST_REGION },
      ec2Client: client,
      assetsDir: packageAssetsDir,
    });

    expect(result.config.exposure).toBe("tailscale");
    expect(result.network).toEqual({
      vpcId: VPC_ID,
      subnetId: SUBNET_ID,
      availabilityZone: AZ,
      egressKind: "nat",
    });
    const template = Template.fromStack(result.stack);
    template.resourceCountIs("AWS::EC2::EIP", 0);
    template.resourceCountIs("AWS::EC2::EIPAssociation", 0);
    const allOutputs: unknown = template.findOutputs("*");
    expect(allOutputs).toMatchObject({
      PublicIp: { Value: "" },
      Hostname: { Value: "box.tail1234.ts.net" },
      OpenCodeUrl: { Value: "https://box.tail1234.ts.net" },
      BucketName: { Value: `opencode-bazook-${TEST_ACCOUNT}` },
      InstanceName: { Value: "opencode-bazook" },
    });
    if (!isRecord(allOutputs)) {
      throw new Error("Expected stack outputs to be an object");
    }
    expect(Object.keys(allOutputs)).toHaveLength(5);
  });

  it("rejects Caddy exposure when only a NAT subnet is usable", async () => {
    const client = createFakeClient("nat");
    await expect(
      buildOpenCodeBazookApp({
        context: {
          [amiContextKey(TEST_ACCOUNT, TEST_REGION)]: AMI_ID,
        },
        environment: { account: TEST_ACCOUNT, region: TEST_REGION },
        ec2Client: client,
        assetsDir: packageAssetsDir,
      }),
    ).rejects.toThrow(
      /exposure "caddy" requires a public internet-gateway subnet.*Use exposure "tailscale"/,
    );
  });

  it("accepts an explicit NAT subnet pin with Tailscale exposure", async () => {
    const client = createFakeClient("nat");
    const result = await buildOpenCodeBazookApp({
      context: {
        subnetId: SUBNET_ID,
        exposure: "tailscale",
        tailscaleHostname: "box.tail1234.ts.net",
        [amiContextKey(TEST_ACCOUNT, TEST_REGION)]: AMI_ID,
      },
      environment: { account: TEST_ACCOUNT, region: TEST_REGION },
      ec2Client: client,
      assetsDir: packageAssetsDir,
    });

    expect(result.network).toEqual({
      vpcId: VPC_ID,
      subnetId: SUBNET_ID,
      availabilityZone: AZ,
      egressKind: "nat",
    });
    expect(
      client.commands.some(
        (command) => command.constructor.name === "DescribeVpcsCommand",
      ),
    ).toBe(false);
    expect(
      client.commands.some(
        (command) => command instanceof DescribeNatGatewaysCommand,
      ),
    ).toBe(true);
  });

  it("exports the builder and default CDK feature-flag context from the package root", async () => {
    const root = await import("@opencode-bazook/infra");
    const defaults = await import("@opencode-bazook/infra/default-context");

    expect(typeof root.buildOpenCodeBazookApp).toBe("function");
    expect(root.DEFAULT_CDK_CONTEXT).toBe(defaults.DEFAULT_CDK_CONTEXT);
    expect(
      defaults.DEFAULT_CDK_CONTEXT["@aws-cdk/core:newStyleStackSynthesis"],
    ).toBe(true);
  });
});
