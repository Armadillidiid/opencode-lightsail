import { Tags } from "aws-cdk-lib";
import { CfnLifecyclePolicy } from "aws-cdk-lib/aws-dlm";
import { PolicyStatement, Role, ServicePrincipal } from "aws-cdk-lib/aws-iam";
import type { Construct } from "constructs";
import type { ResolvedConfig } from "../config/types.ts";
import { SNAPSHOT_CRON_EXPRESSION, stackTags } from "./constants.ts";

const DLM_ACTIONS = [
  "ec2:CreateSnapshot",
  "ec2:CreateTags",
  "ec2:DeleteSnapshot",
  "ec2:DescribeInstances",
  "ec2:DescribeLockedSnapshots",
  "ec2:DescribeSnapshots",
  "ec2:DescribeTags",
  "ec2:DescribeVolumes",
];

/**
 * Creates a DLM EBS snapshot lifecycle policy targeting volumes tagged
 * project=opencode-bazook, managed-by=cdk, and
 * deployment=<deploymentId>. Snapshots run daily at 03:00 UTC and are retained
 * for backupRetentionDays days. DLM service role gets only the EC2 actions
 * required to create, tag, describe, and delete snapshots. DLM stops managing
 * snapshots when the stack is destroyed; existing snapshots remain until
 * manually deleted or another retention policy handles them.
 */
export const createSnapshotPolicy = (
  scope: Construct,
  config: ResolvedConfig,
): CfnLifecyclePolicy => {
  const role = new Role(scope, "SnapshotRole", {
    assumedBy: new ServicePrincipal("dlm.amazonaws.com"),
    description: `DLM service role for ${config.instanceName} EBS snapshots`,
  });
  role.addToPolicy(
    new PolicyStatement({
      actions: DLM_ACTIONS,
      resources: ["*"],
    }),
  );
  for (const tag of stackTags(config.deploymentId)) {
    Tags.of(role).add(tag.key, tag.value);
  }

  const policy = new CfnLifecyclePolicy(scope, "SnapshotPolicy", {
    description: `${config.instanceName} daily EBS snapshots`,
    executionRoleArn: role.roleArn,
    state: "ENABLED",
    policyDetails: {
      policyType: "EBS_SNAPSHOT_MANAGEMENT",
      resourceLocations: ["CLOUD"],
      resourceTypes: ["VOLUME"],
      targetTags: stackTags(config.deploymentId),
      schedules: [
        {
          name: "Daily",
          copyTags: true,
          createRule: {
            cronExpression: SNAPSHOT_CRON_EXPRESSION,
            location: "CLOUD",
          },
          retainRule: {
            interval: config.backupRetentionDays,
            intervalUnit: "DAYS",
          },
        },
      ],
    },
    tags: stackTags(config.deploymentId),
  });
  return policy;
};
