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

export interface InstanceResources {
  readonly keyPair: KeyPair;
  readonly securityGroup: SecurityGroup;
  readonly role: Role;
  readonly instance: Instance;
  readonly bootstrapAsset: Asset;
  /** Present only for internet-gateway placement. */
  readonly eip: CfnEIP | undefined;
  /** Present only for internet-gateway placement. */
  readonly eipAssociation: CfnEIPAssociation | undefined;
}

export interface StackResources extends InstanceResources {
  readonly bucket: Bucket;
  readonly snapshotPolicy: CfnLifecyclePolicy;
}
