import { Stack } from "aws-cdk-lib";
import type { Construct } from "constructs";
import { stackNameFor } from "../config/constants.ts";
import { createBackupBucket } from "./bucket.ts";
import { createDnsRecord } from "./dns.ts";
import { createInstanceResources } from "./instance.ts";
import { createOutputs } from "./outputs.ts";
import { createSnapshotPolicy } from "./snapshots.ts";
import { applyCanonicalTags } from "./tags.ts";
import type { OpenCodeBazookStackProps } from "./types.ts";

export type { OpenCodeBazookStackProps } from "./types.ts";

/**
 * Composes one deployment in a single stack named
 * `OpenCodeBazook-<deploymentId>`: EC2 instance in the resolver-selected
 * existing IPv4 subnet, an associated Elastic IP only for internet-gateway
 * placement, private retained S3 backup bucket, DLM EBS snapshot policy,
 * optional Route 53 A record (caddy exposure with route53 DNS only), and the
 * five stack outputs. No VPC, subnet, internet gateway, or NAT resources are
 * created, and no secret values are embedded in the template. Destroying the
 * stack retains the bucket.
 */
export class OpenCodeBazookStack extends Stack {
  constructor(scope: Construct, props: OpenCodeBazookStackProps) {
    super(scope, stackNameFor(props.config.deploymentId), props);
    const { config, network, assetsDir } = props;
    applyCanonicalTags(this, config.deploymentId);

    const bucket = createBackupBucket(this, config);
    const instanceResources = createInstanceResources(
      this,
      config,
      network,
      bucket.bucketArn,
      assetsDir,
    );
    const snapshotPolicy = createSnapshotPolicy(this, config);

    if (config.exposure === "caddy" && config.dns.mode === "route53") {
      if (instanceResources.egressKind !== "igw") {
        throw new Error(
          "Route 53 DNS records require internet-gateway placement with an Elastic IP",
        );
      }
      createDnsRecord(
        this,
        config.dns,
        config.recordName,
        instanceResources.eip,
      );
    }

    createOutputs(this, config, {
      ...instanceResources,
      bucket,
      snapshotPolicy,
    });
  }
}
