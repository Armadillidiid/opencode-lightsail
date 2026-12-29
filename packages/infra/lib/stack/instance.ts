/**
 * EC2 instance resources for OpenCodeBazook in an existing IPv4 subnet: ED25519
 * key pair with CDK-managed SSM private key, IPv4-only security group, IAM role
 * with SSM/S3/Parameter Store/asset read permissions, Ubuntu 24.04 via the
 * regional Canonical public SSM parameter, 80 GiB encrypted gp3 root volume,
 * IMDSv2, tiny CDK-asset user-data stub, and an associated Elastic IP only for
 * internet-gateway placement.
 */
import { createHash } from "node:crypto";
import { Stack, Tags } from "aws-cdk-lib";
import {
  BlockDeviceVolume,
  CfnEIP,
  CfnEIPAssociation,
  EbsDeviceVolumeType,
  HttpTokens,
  Instance,
  InstanceType,
  KeyPair,
  KeyPairFormat,
  KeyPairType,
  MachineImage,
  OperatingSystemType,
  Peer,
  Port,
  SecurityGroup,
  SubnetType,
  UserData,
  Vpc,
} from "aws-cdk-lib/aws-ec2";
import {
  ManagedPolicy,
  PolicyStatement,
  Role,
  ServicePrincipal,
} from "aws-cdk-lib/aws-iam";
import { Asset } from "aws-cdk-lib/aws-s3-assets";
import type { Construct } from "constructs";
import { AMI_SSM_PARAMETER, defaultKeyPairName } from "../config/constants.ts";
import type { ResolvedConfig } from "../config/types.ts";
import { renderBootstrap, renderUserDataStub } from "../user-data/render.ts";
import { stageBootstrapAsset } from "../user-data/staging.ts";
import {
  BACKUP_PREFIX,
  publicPortsFor,
  ROOT_DEVICE_NAME,
  ROOT_VOLUME_SIZE_GIB,
  stackTags,
} from "./constants.ts";
import type { ResolvedNetwork } from "./network.ts";
import type { InstanceResources } from "./types.ts";

const parameterArn = (scope: Construct, parameterName: string): string =>
  Stack.of(scope).formatArn({
    service: "ssm",
    resource: "parameter",
    resourceName: parameterName.replace(/^\//, ""),
  });

const grantInstanceRoleAccess = (
  scope: Construct,
  config: ResolvedConfig,
  bucketArn: string,
  bootstrapAsset: Asset,
): Role => {
  const role = new Role(scope, "InstanceRole", {
    assumedBy: new ServicePrincipal("ec2.amazonaws.com"),
    description: `EC2 instance role for ${config.instanceName}`,
    managedPolicies: [
      ManagedPolicy.fromAwsManagedPolicyName("AmazonSSMManagedInstanceCore"),
    ],
  });

  role.addToPolicy(
    new PolicyStatement({
      sid: "BackupBucketList",
      actions: ["s3:ListBucket"],
      resources: [bucketArn],
      conditions: {
        StringLike: { "s3:prefix": [`${BACKUP_PREFIX}*`] },
      },
    }),
  );
  role.addToPolicy(
    new PolicyStatement({
      sid: "BackupBucketObjects",
      actions: ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
      resources: [`${bucketArn}/${BACKUP_PREFIX}*`],
    }),
  );
  role.addToPolicy(
    new PolicyStatement({
      sid: "SecretsParameter",
      actions: ["ssm:GetParameter", "ssm:PutParameter"],
      resources: [parameterArn(scope, config.secretsParameterName)],
    }),
  );
  if (config.exposure === "tailscale" && config.tailscale !== undefined) {
    role.addToPolicy(
      new PolicyStatement({
        sid: "TailscaleAuthKeyParameter",
        actions: ["ssm:GetParameter"],
        resources: [parameterArn(scope, config.tailscale.authKeyParameterName)],
      }),
    );
  }

  role.addToPolicy(
    new PolicyStatement({
      sid: "BootstrapAssetRead",
      actions: ["s3:GetObject"],
      resources: [
        bootstrapAsset.bucket.arnForObjects(bootstrapAsset.s3ObjectKey),
      ],
    }),
  );
  const stack = Stack.of(scope);
  role.addToPolicy(
    new PolicyStatement({
      sid: "BootstrapSignal",
      actions: [
        "cloudformation:SignalResource",
        "cloudformation:ListStackResources",
      ],
      resources: [
        stack.formatArn({
          service: "cloudformation",
          resource: "stack",
          resourceName: `${stack.stackName}/*`,
        }),
      ],
    }),
  );
  for (const tag of stackTags(config.deploymentId)) {
    Tags.of(role).add(tag.key, tag.value);
  }
  Tags.of(role).add("Name", `${config.instanceName}-role`);
  return role;
};

const createKeyPair = (scope: Construct, config: ResolvedConfig): KeyPair => {
  const keyPair = new KeyPair(scope, "KeyPair", {
    keyPairName: defaultKeyPairName(config.deploymentId),
    type: KeyPairType.ED25519,
    format: KeyPairFormat.PEM,
  });
  // Public key only in the template; EC2 stores the private key in the CDK/SSM
  // parameter at /ec2/keypair/<key-pair-id>.
  return keyPair;
};

/** Builds instance-side resources and, for IGW placement, the Elastic IP. */
export const createInstanceResources = (
  scope: Construct,
  config: ResolvedConfig,
  network: ResolvedNetwork,
  bucketArn: string,
  assetsDir?: string,
): InstanceResources => {
  const stack = Stack.of(scope);
  const userDataValues = { ...config, stackName: stack.stackName };
  const bootstrapScript = renderBootstrap(userDataValues, assetsDir);
  const bootstrapPath = stageBootstrapAsset(bootstrapScript);
  const bootstrapSha256 = createHash("sha256")
    .update(bootstrapScript, "utf8")
    .digest("hex");
  const bootstrapAsset = new Asset(scope, "BootstrapAsset", {
    path: bootstrapPath,
  });

  const keyPair = createKeyPair(scope, config);

  const isIgw = network.egressKind === "igw";
  const vpc = Vpc.fromVpcAttributes(scope, "ExistingVpc", {
    vpcId: network.vpcId,
    availabilityZones: [network.availabilityZone],
    ...(isIgw
      ? { publicSubnetIds: [network.subnetId] }
      : { privateSubnetIds: [network.subnetId] }),
  });

  const securityGroup = new SecurityGroup(scope, "SecurityGroup", {
    vpc,
    description: "OpenCodeBazook instance ingress (SSH and exposure ports)",
    allowAllOutbound: true,
    allowAllIpv6Outbound: false,
  });
  for (const port of publicPortsFor(config.exposure)) {
    securityGroup.addIngressRule(
      Peer.anyIpv4(),
      Port.tcp(port),
      `Allow TCP ${port} from IPv4`,
    );
  }
  for (const tag of stackTags(config.deploymentId)) {
    Tags.of(securityGroup).add(tag.key, tag.value);
  }
  Tags.of(securityGroup).add("Name", `${config.instanceName}-sg`);

  const role = grantInstanceRoleAccess(
    scope,
    config,
    bucketArn,
    bootstrapAsset,
  );

  const userData = renderUserDataStub(userDataValues, {
    bucket: bootstrapAsset.s3BucketName,
    key: bootstrapAsset.s3ObjectKey,
    sha256: bootstrapSha256,
  });

  const instance = new Instance(scope, "Instance", {
    vpc,
    vpcSubnets: {
      subnetType: isIgw ? SubnetType.PUBLIC : SubnetType.PRIVATE_WITH_EGRESS,
    },
    ...(isIgw ? {} : { associatePublicIpAddress: false }),
    availabilityZone: network.availabilityZone,
    instanceType: new InstanceType(config.instanceType),
    machineImage: MachineImage.fromSsmParameter(AMI_SSM_PARAMETER, {
      os: OperatingSystemType.LINUX,
      cachedInContext: true,
    }),
    keyPair,
    securityGroup,
    role,
    blockDevices: [
      {
        deviceName: ROOT_DEVICE_NAME,
        volume: BlockDeviceVolume.ebs(ROOT_VOLUME_SIZE_GIB, {
          volumeType: EbsDeviceVolumeType.GP3,
          encrypted: true,
          deleteOnTermination: true,
        }),
      },
    ],
    propagateTagsToVolumeOnCreation: true,
    httpTokens: HttpTokens.REQUIRED,
    userData: UserData.custom(userData),
    userDataCausesReplacement: true,
  });
  instance.instance.cfnOptions.creationPolicy = {
    resourceSignal: {
      count: 1,
      timeout: "PT10M",
    },
  };

  for (const tag of stackTags(config.deploymentId)) {
    Tags.of(instance).add(tag.key, tag.value);
  }
  Tags.of(instance).add("Name", config.instanceName);

  const baseResources = {
    keyPair,
    securityGroup,
    role,
    instance,
    bootstrapAsset,
  };

  if (network.egressKind !== "igw") {
    return { ...baseResources, egressKind: "nat" };
  }

  const eip = new CfnEIP(scope, "ElasticIp", {
    domain: "vpc",
    tags: [
      { key: "Name", value: `${config.instanceName}-ip` },
      ...stackTags(config.deploymentId),
    ],
  });
  const eipAssociation = new CfnEIPAssociation(scope, "ElasticIpAssociation", {
    allocationId: eip.attrAllocationId,
    instanceId: instance.instanceId,
  });

  return {
    ...baseResources,
    egressKind: "igw",
    eip,
    eipAssociation,
  };
};
