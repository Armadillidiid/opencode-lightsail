/**
 * Stack props and resource bundle contracts shared by stack builders and outputs.
 * config is already validated and resolved by loadConfig.
 */
import type { StackProps } from "aws-cdk-lib";
import type { CfnLifecyclePolicy } from "aws-cdk-lib/aws-dlm";
import type {
  CfnEIP,
  CfnEIPAssociation,
  Instance,
  KeyPair,
  SecurityGroup,
} from "aws-cdk-lib/aws-ec2";
import type { Role } from "aws-cdk-lib/aws-iam";
import type { Bucket } from "aws-cdk-lib/aws-s3";
import type { Asset } from "aws-cdk-lib/aws-s3-assets";
import type { ResolvedConfig } from "../config/types.ts";
import type { ResolvedNetwork } from "./network.ts";

export interface OpenCodeBazookStackProps extends StackProps {
  config: ResolvedConfig;
  /** Existing VPC/subnet resolved by resolveStackNetwork at synth time. */
  network: ResolvedNetwork;
  /** Directory containing user-data and bootstrap assets. */
  assetsDir?: string;
}

interface InstanceResourcesBase {
  readonly keyPair: KeyPair;
  readonly securityGroup: SecurityGroup;
  readonly role: Role;
  readonly instance: Instance;
  readonly bootstrapAsset: Asset;
}

/** Internet-gateway placement owns an Elastic IP and its instance association. */
export interface IgwInstanceResources extends InstanceResourcesBase {
  readonly egressKind: "igw";
  readonly eip: CfnEIP;
  readonly eipAssociation: CfnEIPAssociation;
}

/** NAT placement has no public IPv4 address and therefore no Elastic IP. */
export interface NatInstanceResources extends InstanceResourcesBase {
  readonly egressKind: "nat";
}

export type InstanceResources = IgwInstanceResources | NatInstanceResources;

export type StackResources = InstanceResources & {
  readonly bucket: Bucket;
  readonly snapshotPolicy: CfnLifecyclePolicy;
};
