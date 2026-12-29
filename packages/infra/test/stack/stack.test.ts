import { createHash } from "node:crypto";
import { App } from "aws-cdk-lib";
import { KeyPair } from "aws-cdk-lib/aws-ec2";
import { Template } from "aws-cdk-lib/assertions";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AMI_SSM_PARAMETER } from "../../lib/config/constants.ts";
import { loadConfig } from "../../lib/config/load-config.ts";
import { publicPortsFor } from "../../lib/stack/constants.ts";
import { resolveStackNetwork } from "../../lib/stack/network.ts";
import type {
  Ec2ClientLike,
  Ec2Command,
  Ec2Response,
} from "../../lib/stack/network.ts";
import { OpenCodeBazookStack } from "../../lib/stack/stack.ts";
import type { ResolvedNetwork } from "../../lib/stack/network.ts";
import { renderBootstrap } from "../../lib/user-data/render.ts";
import {
  assertShellSyntax,
  USER_DATA_BUDGET_BYTES,
  USER_DATA_ENCODED_BUDGET_BYTES,
  userDataSizes,
} from "../helpers.ts";

type JsonObject = Record<string, unknown>;

const TEST_ACCOUNT = "123456789012";
const TEST_REGION = "eu-west-2";
const AMI_ID = "ami-0123456789abcdef0";
const AMI_CONTEXT_KEY = `ssm:account=${TEST_ACCOUNT}:parameterName=${AMI_SSM_PARAMETER}:region=${TEST_REGION}`;
const TEST_NETWORK: ResolvedNetwork = {
  vpcId: "vpc-0123456789abcdef0",
  subnetId: "subnet-0123456789abcdef0",
  availabilityZone: "eu-west-2a",
  egressKind: "igw",
};
const TEST_NAT_NETWORK: ResolvedNetwork = {
  vpcId: "vpc-0aaaaaaaaaaaaaaaa",
  subnetId: "subnet-0aaaaaaaaaaaaaaaa",
  availabilityZone: "eu-west-2b",
  egressKind: "nat",
};

const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asObject = (value: unknown, label: string): JsonObject => {
  if (!isJsonObject(value))
    throw new Error(`Expected ${label} to be an object`);
  return value;
};

const asArray = (value: unknown, label: string): unknown[] => {
  if (!Array.isArray(value))
    throw new Error(`Expected ${label} to be an array`);
  return value;
};

const findResources = (
  template: Template,
  type: string,
): Array<{ logicalId: string; resource: JsonObject }> =>
  Object.entries(
    asObject(template.findResources(type), `resources ${type}`),
  ).map(([logicalId, value]) => ({
    logicalId,
    resource: asObject(value, `${type} ${logicalId}`),
  }));

const firstResource = (
  template: Template,
  type: string,
): { logicalId: string; resource: JsonObject } => {
  const entry = findResources(template, type).at(0);
  if (!entry) throw new Error(`Expected a ${type} resource`);
  return entry;
};

const propertiesOf = (entry: {
  logicalId: string;
  resource: JsonObject;
}): JsonObject =>
  asObject(entry.resource.Properties, `${entry.logicalId} Properties`);

const outputs = (template: Template): JsonObject =>
  asObject(template.findOutputs("*"), "outputs");

const createAppStack = (
  context: Record<string, unknown> = {},
  network: ResolvedNetwork = TEST_NETWORK,
  id = "Test",
) => {
  const app = new App({
    context: { ...context, [AMI_CONTEXT_KEY]: AMI_ID },
  });
  const config = loadConfig((key) => app.node.tryGetContext(key), {
    CDK_DEFAULT_ACCOUNT: TEST_ACCOUNT,
    CDK_DEFAULT_REGION: TEST_REGION,
  });
  const stack = new OpenCodeBazookStack(app, id, {
    config,
    network,
    env: { account: TEST_ACCOUNT, region: TEST_REGION },
  });
  return { app, config, stack };
};

const templateFor = (
  context: Record<string, unknown> = {},
  id = "Test",
): Template =>
  Template.fromStack(createAppStack(context, TEST_NETWORK, id).stack);

const stubFor = (template: Template): string => {
  const instance = firstResource(template, "AWS::EC2::Instance");
  const userData = asObject(
    propertiesOf(instance).UserData,
    "instance UserData",
  );
  const content = userData["Fn::Base64"];
  if (typeof content !== "string") {
    throw new Error("Expected Fn::Base64 string for instance UserData");
  }
  return content;
};

const findTag = (tags: unknown, key: string): string | undefined => {
  for (const tag of asArray(tags, "tags")) {
    const object = asObject(tag, "tag");
    if (object.Key === key && typeof object.Value === "string") {
      return object.Value;
    }
  }
  return undefined;
};

const instanceRoleAndPolicy = (template: Template) => {
  const roles = findResources(template, "AWS::IAM::Role");
  const instanceRole = roles.find(({ resource }) => {
    const properties = propertiesOf({ logicalId: "", resource });
    const assume = asObject(
      properties.AssumeRolePolicyDocument,
      "assume policy",
    );
    const statements = asArray(assume.Statement, "assume statements");
    return statements.some((statement) => {
      const object = asObject(statement, "assume statement");
      const principal = asObject(object.Principal, "principal");
      return principal.Service === "ec2.amazonaws.com";
    });
  });
  if (!instanceRole) throw new Error("Expected an EC2 instance role");
  const policies = findResources(template, "AWS::IAM::Policy");
  const policy = policies.find(({ resource }) => {
    const properties = propertiesOf({ logicalId: "", resource });
    return asArray(properties.Roles, "policy roles").some(
      (role) => isJsonObject(role) && role.Ref === instanceRole.logicalId,
    );
  });
  if (!policy) throw new Error("Expected an inline instance role policy");
  const policyDocument = asObject(
    propertiesOf(policy).PolicyDocument,
    "instance policy document",
  );
  return {
    role: instanceRole,
    roleProperties: propertiesOf(instanceRole),
    policy,
    statements: asArray(
      policyDocument.Statement,
      "instance policy statements",
    ).map((statement, index) =>
      asObject(statement, `instance policy statement ${index}`),
    ),
  };
};

const statementBySid = (statements: JsonObject[], sid: string): JsonObject => {
  const match = statements.find((statement) => statement.Sid === sid);
  if (!match) throw new Error(`Expected policy statement ${sid}`);
  return match;
};

describe("OpenCodeBazookStack", () => {
  let template: Template;

  beforeAll(() => {
    vi.stubEnv("CDK_DEFAULT_ACCOUNT", TEST_ACCOUNT);
    vi.stubEnv("CDK_DEFAULT_REGION", TEST_REGION);
    template = templateFor({}, "DefaultTemplate");
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("creates an EC2 KeyPair with the derived name, ED25519 type, and PEM format", () => {
    const keyPairs = findResources(template, "AWS::EC2::KeyPair");
    expect(keyPairs).toHaveLength(1);
    expect(propertiesOf(keyPairs[0])).toEqual({
      KeyName: "opencode-bazook-key",
      KeyType: "ed25519",
      KeyFormat: "pem",
    });
  });

  it("exposes the CDK-managed private key SSM parameter path for the key pair", () => {
    const { stack } = createAppStack({}, TEST_NETWORK, "KeyPairParameter");
    const keyPair = stack.node.findChild("KeyPair");
    if (!(keyPair instanceof KeyPair)) {
      throw new Error("Expected the EC2 KeyPair construct");
    }
    expect(keyPair.privateKey.parameterName).toContain("/ec2/keypair/");
  });

  it("creates an IPv4-only security group with 22/80/443 ingress and IPv4 egress", () => {
    const groups = findResources(template, "AWS::EC2::SecurityGroup");
    expect(groups).toHaveLength(1);
    const properties = propertiesOf(groups[0]);
    expect(properties.VpcId).toBe(TEST_NETWORK.vpcId);
    expect(properties.GroupDescription).toBe(
      "OpenCodeBazook instance ingress (SSH and exposure ports)",
    );
    const ingress = asArray(
      properties.SecurityGroupIngress,
      "SecurityGroupIngress",
    ).map((rule) => asObject(rule, "ingress rule"));
    expect(ingress).toHaveLength(3);
    expect(
      ingress.map((rule) => Number(rule.FromPort)).sort((a, b) => a - b),
    ).toEqual([22, 80, 443]);
    for (const rule of ingress) {
      expect(rule.ToPort).toBe(rule.FromPort);
      expect(rule.IpProtocol).toBe("tcp");
      expect(rule.CidrIp).toBe("0.0.0.0/0");
      expect(rule.CidrIpv6).toBeUndefined();
    }
    const egress = asArray(
      properties.SecurityGroupEgress,
      "SecurityGroupEgress",
    ).map((rule) => asObject(rule, "egress rule"));
    expect(egress).toEqual([
      expect.objectContaining({
        CidrIp: "0.0.0.0/0",
        IpProtocol: "-1",
      }),
    ]);
    expect(JSON.stringify(properties)).not.toContain("::/0");
    expect(JSON.stringify(properties)).not.toContain("Ipv6");
  });

  it("uses exposure-specific public ports", () => {
    expect(publicPortsFor("caddy")).toEqual([22, 80, 443]);
    expect(publicPortsFor("tailscale")).toEqual([22]);
  });

  it("creates one instance with the Canonical AMI, instance type, key pair, root volume, and IMDSv2", () => {
    const instances = findResources(template, "AWS::EC2::Instance");
    expect(instances).toHaveLength(1);
    const properties = propertiesOf(instances[0]);
    const keyPair = firstResource(template, "AWS::EC2::KeyPair");
    const instanceProfile = firstResource(
      template,
      "AWS::IAM::InstanceProfile",
    );
    const securityGroup = firstResource(template, "AWS::EC2::SecurityGroup");
    expect(properties).toMatchObject({
      ImageId: AMI_ID,
      InstanceType: "t3.medium",
      AvailabilityZone: TEST_NETWORK.availabilityZone,
      SubnetId: TEST_NETWORK.subnetId,
      KeyName: { Ref: keyPair.logicalId },
      IamInstanceProfile: { Ref: instanceProfile.logicalId },
      SecurityGroupIds: [
        { "Fn::GetAtt": [securityGroup.logicalId, "GroupId"] },
      ],
      MetadataOptions: {
        HttpTokens: "required",
      },
      PropagateTagsToVolumeOnCreation: true,
      BlockDeviceMappings: [
        {
          DeviceName: "/dev/sda1",
          Ebs: {
            DeleteOnTermination: true,
            Encrypted: true,
            VolumeSize: 80,
            VolumeType: "gp3",
          },
        },
      ],
    });
    expect(findTag(properties.Tags, "Name")).toBe("opencode-bazook");
    expect(findTag(properties.Tags, "project")).toBe("opencode-bazook");
    expect(findTag(properties.Tags, "managed-by")).toBe("cdk");
    expect(properties.UserDataCausesReplacement).toBeUndefined();
  });

  it("embeds a tiny user-data stub referencing the bootstrap CDK asset and expected SHA", () => {
    const stub = stubFor(template);
    const sizes = userDataSizes(stub);
    expect(sizes.rawBytes).toBeLessThanOrEqual(USER_DATA_BUDGET_BYTES);
    expect(sizes.base64Bytes).toBeLessThanOrEqual(
      USER_DATA_ENCODED_BUDGET_BYTES,
    );
    expect(stub.startsWith("#!/bin/bash\n")).toBe(true);
    expect(stub).toContain(
      'BOOTSTRAP_PATH="/usr/local/sbin/opencode-bootstrap.sh"',
    );
    expect(stub).toContain("s3://cdk-hnb659fds-assets-123456789012-eu-west-2/");
    expect(stub).toContain(".sh");
    const expectedBootstrap = renderBootstrap(
      createAppStack({}, TEST_NETWORK, "StubHash").config,
    );
    const expectedSha = createHash("sha256")
      .update(expectedBootstrap, "utf8")
      .digest("hex");
    expect(stub).toContain(`BOOTSTRAP_SHA256="${expectedSha}"`);
    expect(stub).toContain("amazon-ssm-agent");
    expect(stub).not.toMatch(/apt-get install[^\n]*\bawscli\b/);
    expect(stub).toContain("apt-get install -y ca-certificates curl unzip");
    expect(stub).toContain(
      "https://awscli.amazonaws.com/awscli-exe-linux-$(uname -m).zip",
    );
    expect(stub).toContain('"${awscli_tmp}/aws/install" --update');
    expect(stub).not.toContain('"${awscli_tmp}/aws/install --update"');
    expect(stub).toContain("aws s3 cp");
    expect(stub).toContain("sha256sum");
    expect(stub).toContain("exec /bin/bash");
    expect(stub).not.toContain("gzip -dc");
    expect(stub).not.toContain("opencode-user-data.sh");
    expect(stub).not.toContain("#!/bin/sh");
    expect(stub).not.toMatch(/OPENCODE_PASSWORD=[0-9a-f]{16,}/);
    assertShellSyntax("bash", stub);
  });

  it("creates no VPC, subnet, internet gateway, NAT, Lambda, custom resource, SSM parameter, or KMS resources", () => {
    for (const type of [
      "AWS::EC2::VPC",
      "AWS::EC2::Subnet",
      "AWS::EC2::InternetGateway",
      "AWS::EC2::VPCGatewayAttachment",
      "AWS::EC2::NatGateway",
      "AWS::EC2::RouteTable",
      "AWS::EC2::Route",
      "AWS::EC2::LaunchTemplate",
      "AWS::Lambda::Function",
      "AWS::Lambda::Version",
      "AWS::CloudFormation::CustomResource",
      "Custom::Trigger",
      "AWS::SSM::Parameter",
      "AWS::KMS::Key",
      "AWS::KMS::Alias",
    ]) {
      template.resourceCountIs(type, 0);
    }
    const all: unknown = template.toJSON();
    const types = Object.values(
      asObject(asObject(all, "template").Resources, "resources"),
    ).map((resource) => asObject(resource, "resource").Type);
    expect(types.some((type) => String(type).includes("Lightsail"))).toBe(
      false,
    );
  });

  it("grants the instance role SSM managed core and least-privilege S3, SSM, and asset access", () => {
    const { roleProperties, statements } = instanceRoleAndPolicy(template);
    expect(JSON.stringify(roleProperties.ManagedPolicyArns)).toContain(
      "AmazonSSMManagedInstanceCore",
    );
    expect(statements).toHaveLength(4);

    const listStatement = statementBySid(statements, "BackupBucketList");
    expect(listStatement).toMatchObject({
      Effect: "Allow",
      Action: "s3:ListBucket",
      Condition: { StringLike: { "s3:prefix": ["backups/*"] } },
    });
    expect(JSON.stringify(listStatement.Resource)).toContain("Bucket");

    const objectStatement = statementBySid(statements, "BackupBucketObjects");
    expect(objectStatement.Action).toEqual([
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
    ]);
    expect(JSON.stringify(objectStatement.Resource)).toContain("/backups/*");

    const secretsStatement = statementBySid(statements, "SecretsParameter");
    expect(secretsStatement.Action).toEqual([
      "ssm:GetParameter",
      "ssm:PutParameter",
    ]);
    const secretsResource = JSON.stringify(secretsStatement.Resource);
    expect(secretsResource).toContain(
      ":ssm:eu-west-2:123456789012:parameter/opencode-bazook/opencode-bazook/secrets.env",
    );
    expect(secretsResource).not.toContain("*");

    const assetStatement = statementBySid(statements, "BootstrapAssetRead");
    expect(JSON.stringify(assetStatement.Action)).toContain("s3:GetObject");
    expect(JSON.stringify(assetStatement.Action)).not.toContain("*");
    const assetResource = JSON.stringify(assetStatement.Resource);
    expect(assetResource).toContain(
      "cdk-hnb659fds-assets-123456789012-eu-west-2",
    );
    expect(assetResource).toMatch(/[0-9a-f]{64}\.sh/);
    expect(assetResource).not.toContain("/*");

    const serialized =
      JSON.stringify(roleProperties) + JSON.stringify(statements);
    expect(serialized).not.toContain("lightsail:");
    expect(serialized).not.toContain("tailscale-auth-key");
    expect(serialized).not.toContain("ssm:*");
  });

  it("creates the instance profile and associates it with the instance role", () => {
    const profile = firstResource(template, "AWS::IAM::InstanceProfile");
    const { role } = instanceRoleAndPolicy(template);
    expect(propertiesOf(profile)).toEqual({
      Roles: [{ Ref: role.logicalId }],
    });
  });

  it("creates a retained private S3 backup bucket with SSE-S3, no versioning, and enforceSSL", () => {
    template.resourceCountIs("AWS::S3::Bucket", 1);
    const bucket = firstResource(template, "AWS::S3::Bucket");
    expect(bucket.resource.DeletionPolicy).toBe("Retain");
    expect(bucket.resource.UpdateReplacePolicy).toBe("Retain");
    const properties = propertiesOf(bucket);
    expect(properties).toMatchObject({
      BucketName: "opencode-bazook-123456789012",
      BucketEncryption: {
        ServerSideEncryptionConfiguration: [
          { ServerSideEncryptionByDefault: { SSEAlgorithm: "AES256" } },
        ],
      },
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
    });
    expect(properties.VersioningConfiguration).toBeUndefined();
    expect(findTag(properties.Tags, "project")).toBe("opencode-bazook");
    expect(findTag(properties.Tags, "managed-by")).toBe("cdk");

    template.resourceCountIs("AWS::S3::BucketPolicy", 1);
    const policy = firstResource(template, "AWS::S3::BucketPolicy");
    const document = asObject(
      propertiesOf(policy).PolicyDocument,
      "bucket policy document",
    );
    const statement = asObject(
      asArray(document.Statement, "bucket policy statements")[0],
      "bucket policy statement",
    );
    expect(statement).toMatchObject({
      Effect: "Deny",
      Action: "s3:*",
      Condition: { Bool: { "aws:SecureTransport": "false" } },
    });
  });

  it("allocates and associates an Elastic IP and uses it for PublicIp", () => {
    const eip = firstResource(template, "AWS::EC2::EIP");
    expect(propertiesOf(eip)).toMatchObject({ Domain: "vpc" });
    expect(findTag(propertiesOf(eip).Tags, "Name")).toBe("opencode-bazook-ip");
    expect(findTag(propertiesOf(eip).Tags, "project")).toBe("opencode-bazook");
    expect(findTag(propertiesOf(eip).Tags, "managed-by")).toBe("cdk");

    const association = firstResource(template, "AWS::EC2::EIPAssociation");
    const instance = firstResource(template, "AWS::EC2::Instance");
    expect(propertiesOf(association)).toEqual({
      AllocationId: { "Fn::GetAtt": [eip.logicalId, "AllocationId"] },
      InstanceId: { Ref: instance.logicalId },
    });

    const allOutputs = outputs(template);
    expect(allOutputs.PublicIp).toEqual({
      Value: { "Fn::GetAtt": [eip.logicalId, "PublicIp"] },
    });
  });

  it("creates a DLM EBS snapshot policy with tag targeting, daily 03:00 UTC cron, and retention", () => {
    const policies = findResources(template, "AWS::DLM::LifecyclePolicy");
    expect(policies).toHaveLength(1);
    const properties = propertiesOf(policies[0]);
    expect(properties.State).toBe("ENABLED");
    const details = asObject(properties.PolicyDetails, "policy details");
    expect(details).toMatchObject({
      PolicyType: "EBS_SNAPSHOT_MANAGEMENT",
      ResourceLocations: ["CLOUD"],
      ResourceTypes: ["VOLUME"],
      TargetTags: [
        { Key: "project", Value: "opencode-bazook" },
        { Key: "managed-by", Value: "cdk" },
      ],
      Schedules: [
        {
          Name: "Daily",
          CopyTags: true,
          CreateRule: {
            CronExpression: "cron(0 3 * * ? *)",
            Location: "CLOUD",
          },
          RetainRule: { Interval: 30, IntervalUnit: "DAYS" },
        },
      ],
    });

    const roles = findResources(template, "AWS::IAM::Role");
    const dlmRole = roles.find(({ resource }) => {
      const assume = asObject(
        propertiesOf({ logicalId: "", resource }).AssumeRolePolicyDocument,
        "dlm assume",
      );
      return asArray(assume.Statement, "dlm assume statements").some(
        (entry) => {
          const statement = asObject(entry, "dlm assume statement");
          const principal = asObject(statement.Principal, "principal");
          return principal.Service === "dlm.amazonaws.com";
        },
      );
    });
    if (!dlmRole) throw new Error("Expected DLM service role");
    expect(properties.ExecutionRoleArn).toEqual({
      "Fn::GetAtt": [dlmRole.logicalId, "Arn"],
    });
    const dlmPolicy = findResources(template, "AWS::IAM::Policy").find(
      ({ resource }) =>
        asArray(propertiesOf({ logicalId: "", resource }).Roles, "roles").some(
          (role) => isJsonObject(role) && role.Ref === dlmRole.logicalId,
        ),
    );
    if (!dlmPolicy) throw new Error("Expected DLM policy");
    const dlmStatements = asArray(
      asObject(propertiesOf(dlmPolicy).PolicyDocument, "dlm policy document")
        .Statement,
      "dlm statements",
    );
    const actions = JSON.stringify(dlmStatements);
    for (const action of [
      "ec2:CreateSnapshot",
      "ec2:DeleteSnapshot",
      "ec2:DescribeVolumes",
      "ec2:DescribeSnapshots",
    ]) {
      expect(actions).toContain(action);
    }
  });

  it("passes backupRetentionDays into DLM retention", () => {
    const custom = templateFor(
      { backupRetentionDays: "7" },
      "RetentionOverride",
    );
    const details = asObject(
      propertiesOf(firstResource(custom, "AWS::DLM::LifecyclePolicy"))
        .PolicyDetails,
      "policy details",
    );
    const schedules = asArray(details.Schedules, "schedules");
    expect(asObject(schedules[0], "schedule").RetainRule).toEqual({
      Interval: 7,
      IntervalUnit: "DAYS",
    });
  });

  it("creates no Route 53 resources in manual DNS mode and ignores DNS settings", () => {
    template.resourceCountIs("AWS::Route53::RecordSet", 0);
    template.resourceCountIs("AWS::Route53::HostedZone", 0);

    const manual = templateFor(
      {
        dnsMode: "manual",
        hostedZoneId: "Z1234567890ABC",
        recordName: "box.example.com",
      },
      "ManualWithDnsSettings",
    );
    manual.resourceCountIs("AWS::Route53::RecordSet", 0);
    manual.resourceCountIs("AWS::Route53::HostedZone", 0);
    manual.hasOutput("Hostname", { Value: "opencode.example.com" });
  });

  it("creates a Route 53 A record pointing at the Elastic IP in route53 mode", () => {
    const route53 = templateFor(
      {
        dnsMode: "route53",
        hostedZoneId: "Z1234567890ABC",
      },
      "Route53",
    );
    route53.resourceCountIs("AWS::Route53::HostedZone", 0);
    route53.resourceCountIs("AWS::Route53::RecordSet", 1);
    const eip = firstResource(route53, "AWS::EC2::EIP");
    const record = firstResource(route53, "AWS::Route53::RecordSet");
    expect(propertiesOf(record)).toMatchObject({
      HostedZoneId: "Z1234567890ABC",
      Name: "opencode.example.com.",
      Type: "A",
      TTL: "300",
      ResourceRecords: [{ "Fn::GetAtt": [eip.logicalId, "PublicIp"] }],
    });
    route53.hasOutput("PublicIp", {
      Value: { "Fn::GetAtt": [eip.logicalId, "PublicIp"] },
    });
    route53.hasOutput("OpenCodeUrl", { Value: "https://opencode.example.com" });
  });

  it("uses a custom Route 53 record name without duplicating the zone suffix", () => {
    const route53 = templateFor(
      {
        hostname: "opencode.example.com",
        dnsMode: "route53",
        hostedZoneId: "Z1234567890ABC",
        recordName: "app.example.com",
      },
      "Route53CustomName",
    );
    route53.hasResourceProperties("AWS::Route53::RecordSet", {
      HostedZoneId: "Z1234567890ABC",
      Name: "app.example.com.",
      Type: "A",
    });
  });

  it("exposes the five documented outputs", () => {
    const allOutputs = outputs(template);
    expect(Object.keys(allOutputs).sort()).toEqual(
      [
        "BucketName",
        "Hostname",
        "InstanceName",
        "OpenCodeUrl",
        "PublicIp",
      ].sort(),
    );
    expect(allOutputs.BucketName).toEqual({
      Value: "opencode-bazook-123456789012",
    });
    expect(allOutputs.Hostname).toEqual({ Value: "opencode.example.com" });
    expect(allOutputs.InstanceName).toEqual({ Value: "opencode-bazook" });
    expect(allOutputs.OpenCodeUrl).toEqual({
      Value: "https://opencode.example.com",
    });
  });

  it("synthesizes context overrides for instance name, type, hostname, and version", () => {
    const override = createAppStack(
      {
        instanceName: "custom-box",
        instanceType: "t3.large",
        hostname: "box.example.com",
        opencodeVersion: "2.7.0",
      },
      TEST_NETWORK,
      "Override",
    );
    const custom = Template.fromStack(override.stack);
    const config = override.config;
    const keyPair = firstResource(custom, "AWS::EC2::KeyPair");
    expect(propertiesOf(keyPair).KeyName).toBe("custom-box-key");
    const instance = firstResource(custom, "AWS::EC2::Instance");
    expect(propertiesOf(instance)).toMatchObject({
      InstanceType: "t3.large",
    });
    expect(findTag(propertiesOf(instance).Tags, "Name")).toBe("custom-box");
    custom.hasResourceProperties("AWS::S3::Bucket", {
      BucketName: "opencode-bazook-123456789012",
    });
    custom.hasOutput("BucketName", { Value: "opencode-bazook-123456789012" });
    custom.hasOutput("InstanceName", { Value: "custom-box" });
    custom.hasOutput("Hostname", { Value: "box.example.com" });
    custom.hasOutput("OpenCodeUrl", { Value: "https://box.example.com" });

    const { statements } = instanceRoleAndPolicy(custom);
    expect(
      JSON.stringify(statementBySid(statements, "SecretsParameter")),
    ).toContain("parameter/opencode-bazook/custom-box/secrets.env");
    expect(config.instanceName).toBe("custom-box");
  });

  it("uses a configured bucket name override and custom network", () => {
    const customNetwork: ResolvedNetwork = {
      vpcId: "vpc-0fedcba9876543210",
      subnetId: "subnet-0fedcba9876543210",
      availabilityZone: "eu-west-2b",
      egressKind: "igw",
    };
    const { stack } = createAppStack(
      { bucketName: "custom-bucket-123" },
      customNetwork,
      "BucketOverride",
    );
    const custom = Template.fromStack(stack);
    custom.hasResourceProperties("AWS::S3::Bucket", {
      BucketName: "custom-bucket-123",
    });
    custom.hasOutput("BucketName", { Value: "custom-bucket-123" });
    custom.hasResourceProperties("AWS::EC2::SecurityGroup", {
      VpcId: customNetwork.vpcId,
    });
    custom.hasResourceProperties("AWS::EC2::Instance", {
      SubnetId: customNetwork.subnetId,
      AvailabilityZone: customNetwork.availabilityZone,
    });
  });

  it("renders http TLS mode OpenCodeUrl from the Elastic IP", () => {
    const httpMode = templateFor({ tlsMode: "http" }, "HttpTlsMode");
    const eip = firstResource(httpMode, "AWS::EC2::EIP");
    httpMode.hasOutput("OpenCodeUrl", {
      Value: {
        "Fn::Join": [
          "",
          ["http://", { "Fn::GetAtt": [eip.logicalId, "PublicIp"] }],
        ],
      },
    });
  });

  it("keeps the bucket name independent of instance name", () => {
    const longInstanceName = "a".repeat(60);
    const longName = templateFor(
      { instanceName: longInstanceName },
      "LongName",
    );
    longName.hasResourceProperties("AWS::S3::Bucket", {
      BucketName: "opencode-bazook-123456789012",
    });
    longName.hasResourceProperties("AWS::EC2::KeyPair", {
      KeyName: `${longInstanceName}-key`,
    });
    const { statements } = instanceRoleAndPolicy(longName);
    expect(
      JSON.stringify(statementBySid(statements, "SecretsParameter")),
    ).toContain(`parameter/opencode-bazook/${longInstanceName}/secrets.env`);
  });
});

const TAILSCALE_CONTEXT = {
  exposure: "tailscale",
  tailscaleHostname: "box.tail1234.ts.net",
} as const;

describe("OpenCodeBazookStack Tailscale exposure", () => {
  beforeAll(() => {
    vi.stubEnv("CDK_DEFAULT_ACCOUNT", TEST_ACCOUNT);
    vi.stubEnv("CDK_DEFAULT_REGION", TEST_REGION);
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("opens only TCP 22 to IPv4 and no HTTP/HTTPS ports", () => {
    const tailscale = templateFor(TAILSCALE_CONTEXT, "TailscaleSecurityGroup");
    const groups = findResources(tailscale, "AWS::EC2::SecurityGroup");
    expect(groups).toHaveLength(1);
    const properties = propertiesOf(groups[0]);
    const ingress = asArray(
      properties.SecurityGroupIngress,
      "SecurityGroupIngress",
    ).map((rule) => asObject(rule, "ingress rule"));
    expect(ingress).toEqual([
      expect.objectContaining({
        IpProtocol: "tcp",
        FromPort: 22,
        ToPort: 22,
        CidrIp: "0.0.0.0/0",
      }),
    ]);
    expect(ingress.some((rule) => Number(rule.FromPort) === 80)).toBe(false);
    expect(ingress.some((rule) => Number(rule.FromPort) === 443)).toBe(false);
    expect(properties.SecurityGroupIngress).not.toContain("::/0");
    expect(JSON.stringify(properties)).not.toContain("Ipv6");
  });

  it("grants ssm:GetParameter only on the exact auth-key parameter ARN", () => {
    const tailscale = templateFor(TAILSCALE_CONTEXT, "TailscaleRole");
    const { roleProperties, statements } = instanceRoleAndPolicy(tailscale);
    expect(JSON.stringify(roleProperties.ManagedPolicyArns)).toContain(
      "AmazonSSMManagedInstanceCore",
    );
    expect(statements).toHaveLength(5);
    const authKey = statementBySid(statements, "TailscaleAuthKeyParameter");
    expect(authKey).toEqual({
      Sid: "TailscaleAuthKeyParameter",
      Effect: "Allow",
      Action: "ssm:GetParameter",
      Resource: {
        "Fn::Join": [
          "",
          [
            "arn:",
            { Ref: "AWS::Partition" },
            ":ssm:eu-west-2:123456789012:parameter/opencode-bazook/opencode-bazook/tailscale-auth-key",
          ],
        ],
      },
    });
    expect(JSON.stringify(authKey.Resource)).not.toContain("*");
    const serialized =
      JSON.stringify(roleProperties) + JSON.stringify(statements);
    expect(serialized).not.toContain("tailscale/opencode-bazook");
    expect(serialized).not.toContain("tailscale-setup.sh");
    expect(serialized).not.toContain("lightsail:");
    expect(serialized.toLowerCase()).not.toContain("auth-key object");
  });

  it("scopes a custom auth-key parameter override to its exact ARN", () => {
    const custom = templateFor(
      {
        ...TAILSCALE_CONTEXT,
        instanceName: "custom-box",
        tailscaleAuthKeyParameterName: "/team/custom/auth-key",
      },
      "TailscaleRoleCustom",
    );
    const { statements } = instanceRoleAndPolicy(custom);
    const authKey = statementBySid(statements, "TailscaleAuthKeyParameter");
    const resource = JSON.stringify(authKey.Resource);
    expect(resource).toContain("parameter/team/custom/auth-key");
    expect(resource).not.toContain("*");
  });

  it("uses Tailscale hostname and port in Hostname and OpenCodeUrl outputs", () => {
    const tailscale = templateFor(TAILSCALE_CONTEXT, "TailscaleOutputs");
    const allOutputs = outputs(tailscale);
    expect(Object.keys(allOutputs).sort()).toEqual(
      [
        "BucketName",
        "Hostname",
        "InstanceName",
        "OpenCodeUrl",
        "PublicIp",
      ].sort(),
    );
    expect(allOutputs.Hostname).toEqual({ Value: "box.tail1234.ts.net" });
    expect(allOutputs.OpenCodeUrl).toEqual({
      Value: "https://box.tail1234.ts.net",
    });
    const eip = firstResource(tailscale, "AWS::EC2::EIP");
    expect(allOutputs.PublicIp).toEqual({
      Value: { "Fn::GetAtt": [eip.logicalId, "PublicIp"] },
    });

    const port = templateFor(
      { ...TAILSCALE_CONTEXT, tailscaleHttpsPort: 8443 },
      "TailscalePortOutputs",
    );
    port.hasOutput("Hostname", { Value: "box.tail1234.ts.net" });
    port.hasOutput("OpenCodeUrl", {
      Value: "https://box.tail1234.ts.net:8443",
    });

    const funnel = templateFor(
      {
        ...TAILSCALE_CONTEXT,
        tailscaleAccess: "funnel",
        tailscaleHttpsPort: 10000,
      },
      "TailscaleFunnelOutputs",
    );
    funnel.hasOutput("OpenCodeUrl", {
      Value: "https://box.tail1234.ts.net:10000",
    });
  });

  it("creates no Route 53, trigger, Lambda, custom resource, or legacy Tailscale resources", () => {
    const tailscale = templateFor(TAILSCALE_CONTEXT, "TailscaleResources");
    for (const type of [
      "AWS::Route53::RecordSet",
      "AWS::Route53::HostedZone",
      "AWS::Lambda::Function",
      "AWS::Lambda::Version",
      "AWS::CloudFormation::CustomResource",
      "Custom::Trigger",
      "AWS::SSM::Parameter",
      "AWS::KMS::Key",
      "AWS::KMS::Alias",
    ]) {
      tailscale.resourceCountIs(type, 0);
    }
    const nonce = templateFor(
      {
        ...TAILSCALE_CONTEXT,
        dnsMode: "manual",
        recordName: "ignored.example.com",
      },
      "TailscaleManualDns",
    );
    nonce.resourceCountIs("AWS::Route53::RecordSet", 0);
    const all: unknown = tailscale.toJSON();
    const types = Object.values(
      asObject(asObject(all, "template").Resources, "resources"),
    ).map((resource) => String(asObject(resource, "resource").Type));
    expect(types.some((type) => type.includes("Lightsail"))).toBe(false);
    expect(JSON.stringify(tailscale.toJSON())).not.toContain(
      "tailscaleAuthKeyObject",
    );
    expect(JSON.stringify(tailscale.toJSON())).not.toContain(
      "setupScriptObject",
    );
  });

  it("retains the backup bucket, EIP, snapshot policy, and OpenCodeBazook tags", () => {
    const tailscale = templateFor(TAILSCALE_CONTEXT, "TailscaleBackup");
    const bucket = firstResource(tailscale, "AWS::S3::Bucket");
    expect(propertiesOf(bucket)).toMatchObject({
      BucketName: "opencode-bazook-123456789012",
    });
    expect(findTag(propertiesOf(bucket).Tags, "project")).toBe(
      "opencode-bazook",
    );
    expect(findTag(propertiesOf(bucket).Tags, "managed-by")).toBe("cdk");
    const eip = firstResource(tailscale, "AWS::EC2::EIP");
    expect(findTag(propertiesOf(eip).Tags, "Name")).toBe("opencode-bazook-ip");
    const instance = firstResource(tailscale, "AWS::EC2::Instance");
    expect(findTag(propertiesOf(instance).Tags, "Name")).toBe(
      "opencode-bazook",
    );
    expect(findTag(propertiesOf(instance).Tags, "project")).toBe(
      "opencode-bazook",
    );
    expect(findTag(propertiesOf(instance).Tags, "managed-by")).toBe("cdk");
    tailscale.resourceCountIs("AWS::DLM::LifecyclePolicy", 1);
  });
});

describe("OpenCodeBazookStack Tailscale NAT placement", () => {
  beforeAll(() => {
    vi.stubEnv("CDK_DEFAULT_ACCOUNT", TEST_ACCOUNT);
    vi.stubEnv("CDK_DEFAULT_REGION", TEST_REGION);
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("creates no Elastic IP or association and requests no public IPv4", () => {
    const stack = createAppStack(
      TAILSCALE_CONTEXT,
      TEST_NAT_NETWORK,
      "TailscaleNatPlacement",
    ).stack;
    const nat = Template.fromStack(stack);
    nat.resourceCountIs("AWS::EC2::EIP", 0);
    nat.resourceCountIs("AWS::EC2::EIPAssociation", 0);
    nat.resourceCountIs("AWS::Route53::RecordSet", 0);

    const instance = firstResource(nat, "AWS::EC2::Instance");
    const properties = propertiesOf(instance);
    expect(properties.SubnetId).toBeUndefined();
    const interfaces = asArray(
      properties.NetworkInterfaces,
      "NetworkInterfaces",
    ).map((entry) => asObject(entry, "network interface"));
    expect(interfaces).toHaveLength(1);
    expect(interfaces[0]).toMatchObject({
      DeviceIndex: "0",
      SubnetId: TEST_NAT_NETWORK.subnetId,
      AssociatePublicIpAddress: false,
    });
    expect(JSON.stringify(properties)).not.toContain(
      `"AssociatePublicIpAddress":true`,
    );
  });

  it("keeps all five outputs with an empty PublicIp and Tailscale hostname and URL", () => {
    const stack = createAppStack(
      TAILSCALE_CONTEXT,
      TEST_NAT_NETWORK,
      "TailscaleNatOutputs",
    ).stack;
    const nat = Template.fromStack(stack);
    const allOutputs = outputs(nat);
    expect(Object.keys(allOutputs).sort()).toEqual(
      [
        "BucketName",
        "Hostname",
        "InstanceName",
        "OpenCodeUrl",
        "PublicIp",
      ].sort(),
    );
    expect(allOutputs.PublicIp).toEqual({ Value: "" });
    expect(allOutputs.Hostname).toEqual({ Value: "box.tail1234.ts.net" });
    expect(allOutputs.OpenCodeUrl).toEqual({
      Value: "https://box.tail1234.ts.net",
    });
    expect(allOutputs.BucketName).toEqual({
      Value: `opencode-bazook-${TEST_ACCOUNT}`,
    });
    expect(allOutputs.InstanceName).toEqual({ Value: "opencode-bazook" });
  });

  it("keeps the Tailscale security group SSH-only and IPv4-only on NAT placement", () => {
    const stack = createAppStack(
      TAILSCALE_CONTEXT,
      TEST_NAT_NETWORK,
      "TailscaleNatSecurityGroup",
    ).stack;
    const nat = Template.fromStack(stack);
    const groups = findResources(nat, "AWS::EC2::SecurityGroup");
    expect(groups).toHaveLength(1);
    const properties = propertiesOf(groups[0]);
    expect(properties.VpcId).toBe(TEST_NAT_NETWORK.vpcId);
    const ingress = asArray(
      properties.SecurityGroupIngress,
      "SecurityGroupIngress",
    ).map((rule) => asObject(rule, "ingress rule"));
    expect(ingress).toEqual([
      expect.objectContaining({
        IpProtocol: "tcp",
        FromPort: 22,
        ToPort: 22,
        CidrIp: "0.0.0.0/0",
      }),
    ]);
    const egress = asArray(
      properties.SecurityGroupEgress,
      "SecurityGroupEgress",
    ).map((rule) => asObject(rule, "egress rule"));
    expect(egress).toEqual([
      expect.objectContaining({ CidrIp: "0.0.0.0/0", IpProtocol: "-1" }),
    ]);
    expect(JSON.stringify(properties)).not.toContain("::/0");
    expect(JSON.stringify(properties)).not.toContain("Ipv6");
  });
});

describe("resolveStackNetwork wiring", () => {
  it("delegates region, subnetId, instanceType, and exposure to the network resolver", async () => {
    const calls: string[] = [];
    const client: Ec2ClientLike = {
      async send(command: Ec2Command): Promise<Ec2Response> {
        calls.push(command.constructor.name);
        switch (command.constructor.name) {
          case "DescribeSubnetsCommand":
            return {
              Subnets: [
                {
                  SubnetId: "subnet-0123456789abcdef0",
                  VpcId: "vpc-0123456789abcdef0",
                  AvailabilityZone: "eu-west-2a",
                  State: "available",
                },
              ],
            };
          case "DescribeRouteTablesCommand":
            return {
              RouteTables: [
                {
                  VpcId: "vpc-0123456789abcdef0",
                  Routes: [
                    {
                      DestinationCidrBlock: "0.0.0.0/0",
                      GatewayId: "igw-0123456789abcdef0",
                      State: "active",
                    },
                  ],
                  Associations: [
                    {
                      SubnetId: "subnet-0123456789abcdef0",
                      Main: false,
                    },
                  ],
                },
              ],
            };
          case "DescribeInstanceTypeOfferingsCommand":
            return {
              InstanceTypeOfferings: [
                { InstanceType: "t3.medium", Location: "eu-west-2a" },
              ],
            };
          default:
            throw new Error(
              `Unexpected EC2 command: ${command.constructor.name}`,
            );
        }
      },
    };
    const network = await resolveStackNetwork(
      {
        region: TEST_REGION,
        subnetId: "subnet-0123456789abcdef0",
        instanceType: "t3.medium",
        exposure: "caddy",
      },
      { client },
    );
    expect(network).toEqual(TEST_NETWORK);
    expect(calls).toContain("DescribeInstanceTypeOfferingsCommand");
    expect(calls).not.toContain("DescribeNatGatewaysCommand");
    expect(calls).not.toContain("DescribeVpcBlockPublicAccessOptionsCommand");
    expect(calls).not.toContain(
      "DescribeVpcBlockPublicAccessExclusionsCommand",
    );
  });

  it("forwards exposure and returns NAT egress for Tailscale", async () => {
    const calls: string[] = [];
    const client: Ec2ClientLike = {
      async send(command: Ec2Command): Promise<Ec2Response> {
        calls.push(command.constructor.name);
        switch (command.constructor.name) {
          case "DescribeSubnetsCommand":
            return {
              Subnets: [
                {
                  SubnetId: "subnet-0aaaaaaaaaaaaaaaa",
                  VpcId: "vpc-0aaaaaaaaaaaaaaaa",
                  AvailabilityZone: "eu-west-2b",
                  State: "available",
                },
              ],
            };
          case "DescribeRouteTablesCommand":
            return {
              RouteTables: [
                {
                  VpcId: "vpc-0aaaaaaaaaaaaaaaa",
                  Routes: [
                    {
                      DestinationCidrBlock: "0.0.0.0/0",
                      NatGatewayId: "nat-0123456789abcdef0",
                      State: "active",
                    },
                  ],
                  Associations: [
                    {
                      SubnetId: "subnet-0aaaaaaaaaaaaaaaa",
                      Main: false,
                    },
                  ],
                },
              ],
            };
          case "DescribeNatGatewaysCommand":
            return {
              NatGateways: [
                {
                  NatGatewayId: "nat-0123456789abcdef0",
                  SubnetId: "subnet-0aaaaaaaaaaaaaaaa",
                },
              ],
            };
          case "DescribeInstanceTypeOfferingsCommand":
            return {
              InstanceTypeOfferings: [
                { InstanceType: "t3.medium", Location: "eu-west-2b" },
              ],
            };
          default:
            throw new Error(
              `Unexpected EC2 command: ${command.constructor.name}`,
            );
        }
      },
    };
    const network = await resolveStackNetwork(
      {
        region: TEST_REGION,
        subnetId: "subnet-0aaaaaaaaaaaaaaaa",
        instanceType: "t3.medium",
        exposure: "tailscale",
      },
      { client },
    );
    expect(network).toEqual(TEST_NAT_NETWORK);
    expect(calls).toContain("DescribeNatGatewaysCommand");
  });
});
