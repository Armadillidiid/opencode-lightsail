import { CfnDeletionPolicy, CfnResource, RemovalPolicy } from "aws-cdk-lib";
import {
  Bucket,
  BlockPublicAccess,
  BucketEncryption,
} from "aws-cdk-lib/aws-s3";
import type { Construct } from "constructs";
import type { ResolvedConfig } from "../config/types.ts";

/**
 * Creates the private, retained S3 backup bucket independent of the disposable
 * instance. Public access is fully blocked, SSE-S3 encrypts at rest, versioning
 * is off, transport is HTTPS-only, and the bucket survives stack removal or
 * replacement.
 */
export const createBackupBucket = (
  scope: Construct,
  config: ResolvedConfig,
): Bucket => {
  const bucket = new Bucket(scope, "Bucket", {
    bucketName: config.bucketName,
    blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
    encryption: BucketEncryption.S3_MANAGED,
    versioned: false,
    enforceSSL: true,
    removalPolicy: RemovalPolicy.RETAIN,
  });
  const bucketResource = bucket.node.defaultChild;
  if (bucketResource instanceof CfnResource) {
    bucketResource.cfnOptions.updateReplacePolicy = CfnDeletionPolicy.RETAIN;
  }
  return bucket;
};
