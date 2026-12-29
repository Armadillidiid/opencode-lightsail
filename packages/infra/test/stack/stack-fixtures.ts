import { App } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { AMI_SSM_PARAMETER } from "../../lib/config/constants.ts";
import { loadConfig } from "../../lib/config/load-config.ts";
import type { ResolvedNetwork } from "../../lib/stack/network.ts";
import { OpenCodeBazookStack } from "../../lib/stack/stack.ts";
import { TEST_DEPLOYMENT_ID } from "../helpers.ts";

export type JsonObject = Record<string, unknown>;

export const TEST_ACCOUNT = "123456789012";
export const TEST_REGION = "eu-west-2";
export const AMI_ID = "ami-0123456789abcdef0";
export const AMI_CONTEXT_KEY = `ssm:account=${TEST_ACCOUNT}:parameterName=${AMI_SSM_PARAMETER}:region=${TEST_REGION}`;
export const TEST_NETWORK: ResolvedNetwork = {
  vpcId: "vpc-0123456789abcdef0",
  subnetId: "subnet-0123456789abcdef0",
  availabilityZone: "eu-west-2a",
  egressKind: "igw",
};
export const TEST_NAT_NETWORK: ResolvedNetwork = {
  vpcId: "vpc-0aaaaaaaaaaaaaaaa",
  subnetId: "subnet-0aaaaaaaaaaaaaaaa",
  availabilityZone: "eu-west-2b",
  egressKind: "nat",
};

export const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const asObject = (value: unknown, label: string): JsonObject => {
  if (!isJsonObject(value))
    throw new Error(`Expected ${label} to be an object`);
  return value;
};

export const asArray = (value: unknown, label: string): unknown[] => {
  if (!Array.isArray(value))
    throw new Error(`Expected ${label} to be an array`);
  return value;
};

export const findResources = (
  template: Template,
  type: string,
): Array<{ logicalId: string; resource: JsonObject }> =>
  Object.entries(
    asObject(template.findResources(type), `resources ${type}`),
  ).map(([logicalId, value]) => ({
    logicalId,
    resource: asObject(value, `${type} ${logicalId}`),
  }));

export const firstResource = (
  template: Template,
  type: string,
): { logicalId: string; resource: JsonObject } => {
  const entry = findResources(template, type).at(0);
  if (!entry) throw new Error(`Expected a ${type} resource`);
  return entry;
};

export const propertiesOf = (entry: {
  logicalId: string;
  resource: JsonObject;
}): JsonObject =>
  asObject(entry.resource.Properties, `${entry.logicalId} Properties`);

export const outputs = (template: Template): JsonObject =>
  asObject(template.findOutputs("*"), "outputs");

export const createAppStack = (
  context: Record<string, unknown> = {},
  network: ResolvedNetwork = TEST_NETWORK,
) => {
  const app = new App({
    context: {
      deploymentId: TEST_DEPLOYMENT_ID,
      ...context,
      [AMI_CONTEXT_KEY]: AMI_ID,
    },
  });
  const config = loadConfig((key) => app.node.tryGetContext(key), {
    CDK_DEFAULT_ACCOUNT: TEST_ACCOUNT,
    CDK_DEFAULT_REGION: TEST_REGION,
  });
  const stack = new OpenCodeBazookStack(app, {
    config,
    network,
    env: { account: TEST_ACCOUNT, region: TEST_REGION },
  });
  return { app, config, stack };
};

export const templateFor = (context: Record<string, unknown> = {}): Template =>
  Template.fromStack(createAppStack(context, TEST_NETWORK).stack);

export const stubFor = (template: Template): string => {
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

export const findTag = (tags: unknown, key: string): string | undefined => {
  for (const tag of asArray(tags, "tags")) {
    const object = asObject(tag, "tag");
    if (object.Key === key && typeof object.Value === "string") {
      return object.Value;
    }
  }
  return undefined;
};

export const instanceRoleAndPolicy = (template: Template) => {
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

export const statementBySid = (
  statements: JsonObject[],
  sid: string,
): JsonObject => {
  const match = statements.find((statement) => statement.Sid === sid);
  if (!match) throw new Error(`Expected policy statement ${sid}`);
  return match;
};
