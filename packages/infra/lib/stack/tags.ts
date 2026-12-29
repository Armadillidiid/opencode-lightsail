import { Tags, type CfnTag } from "aws-cdk-lib";
import type { IConstruct } from "constructs";
import { PROJECT } from "../config/environment.ts";
import { BAZOOK_VERSION } from "../version.ts";

/** Version tag key derived from the shared project constant. */
export const VERSION_TAG_KEY = `${PROJECT}-version`;

export interface CanonicalTag {
  readonly key: string;
  readonly value: string;
}

/** Canonical tags applied to every taggable Deployment stack resource. */
export const canonicalTags = (
  deploymentId: string,
): readonly CanonicalTag[] => [
  { key: "project", value: PROJECT },
  { key: "managed-by", value: "cdk" },
  { key: "deployment", value: deploymentId },
  { key: VERSION_TAG_KEY, value: BAZOOK_VERSION },
];

/**
 * Applies the canonical tags at stack scope so CDK propagates them to every
 * taggable construct beneath it, including raw CloudFormation resources.
 *
 * Known untaggable stack constructs are explicit exceptions:
 * - Elastic IP association (AWS::EC2::EIPAssociation): CloudFormation has no tags property.
 * - Route 53 record (AWS::Route53::RecordSet): record sets do not support tags.
 * - CDK bootstrap asset object: uploaded to the CDK bootstrap bucket; the stack
 *   references its S3 location and creates no taggable resource for it.
 */
export const applyCanonicalTags = (
  scope: IConstruct,
  deploymentId: string,
): void => {
  for (const { key, value } of canonicalTags(deploymentId)) {
    Tags.of(scope).add(key, value);
  }
};

/**
 * Explicit CloudFormation tag list for raw CloudFormation resources, DLM target
 * tags, and resources that need extra non-canonical tags such as Name.
 */
export const canonicalCfnTags = (
  deploymentId: string,
  ...extra: readonly CanonicalTag[]
): CfnTag[] =>
  [...canonicalTags(deploymentId), ...extra].map(({ key, value }) => ({
    key,
    value,
  }));
