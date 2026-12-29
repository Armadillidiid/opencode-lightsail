import { describe, expect, it } from "vitest";
import { Result, Schema } from "effect";
import {
  DeploymentRequest,
  type AwsIdentity,
} from "@opencode-bazook/contracts";
import {
  validateDeploymentRequest,
  type ValidatedDeploymentInput,
} from "../src/deployments/request.ts";

const identity: AwsIdentity = {
  profile: "dev",
  account: "123456789012",
  arn: "arn:aws:iam::123456789012:user/operator",
  defaultRegion: "eu-west-2",
};

const deploymentId = "123e4567-e89b-12d3-a456-426614174000";
const stackId = "OpenCodeBazook-" + deploymentId;
const otherDeploymentId = "9f8e7d6c-5b4a-4321-8fed-cba987654321";

const decode = (value: unknown): DeploymentRequest =>
  Schema.decodeUnknownSync(DeploymentRequest, {
    onExcessProperty: "error",
  })(value);

const success = (
  value: unknown,
  id: AwsIdentity = identity,
  generatedId: string = deploymentId,
): ValidatedDeploymentInput => {
  const result = validateDeploymentRequest(decode(value), id, generatedId);
  if (Result.isFailure(result)) {
    throw new Error(result.failure);
  }
  return result.success;
};

const failure = (
  value: unknown,
  id: AwsIdentity = identity,
  generatedId: string = deploymentId,
): string => {
  const result = validateDeploymentRequest(decode(value), id, generatedId);
  if (Result.isSuccess(result)) {
    throw new Error("expected validation failure");
  }
  return result.failure;
};

describe("deployment request contract decode", () => {
  it("decodes without a stack id field", () => {
    expect(decode({})).toEqual({});
    expect(decode({})).not.toHaveProperty("stackId");
  });

  it.each([
    ["tailscaleAuthKey", "tskey-secret"],
    ["awsSecretAccessKey", "secret"],
    ["sessionToken", "token"],
    ["OPENCODE_PASSWORD", "password"],
    ["account", "123456789012"],
    ["unknownField", "value"],
  ])("rejects excess or secret-like field %s", (key, value) => {
    expect(() => decode({ [key]: value })).toThrow();
  });

  it("rejects a request that carries a stackId field", () => {
    expect(() => decode({ stackId: "OtherStack" })).toThrow();
    expect(() => decode({ stackId: "OpenCodeBazook" })).toThrow();
  });

  it("rejects invalid regions", () => {
    expect(() => decode({ region: "not-a-region" })).toThrow();
  });
});

describe("deployment request validation", () => {
  it("accepts only a decoded DeploymentRequest at the type boundary", () => {
    const requestWithStackId: DeploymentRequest = {
      // @ts-expect-error stackId is not a DeploymentRequest field
      stackId: "OtherStack",
    };
    const rejectUnchecked = () =>
      validateDeploymentRequest(requestWithStackId, identity, deploymentId);
    expect(typeof rejectUnchecked).toBe("function");
  });

  it("maps an empty request to infra defaults using the active identity", () => {
    const validated = success({});
    expect(validated.deploymentId).toBe(deploymentId);
    expect(validated.stackId).toBe(stackId);
    expect(validated.account).toBe("123456789012");
    expect(validated.region).toBe("eu-west-2");
    expect(validated.profile).toBe("dev");
    expect(validated.config).toMatchObject({
      deploymentId,
      hostname: "opencode.example.com",
      instanceName: "opencode-bazook",
      instanceType: "t3.medium",
      region: "eu-west-2",
      bucketName: "opencode-bazook-" + deploymentId,
      secretsParameterName: "/opencode-bazook/" + deploymentId + "/secrets.env",
      backupRetentionDays: 30,
      exposure: "caddy",
      tlsMode: "auto",
    });
    expect(validated.context).toEqual({ deploymentId });
  });

  it("namespaces defaults from the generated deployment id", () => {
    const validated = success({}, identity, otherDeploymentId);
    expect(validated.deploymentId).toBe(otherDeploymentId);
    expect(validated.stackId).toBe("OpenCodeBazook-" + otherDeploymentId);
    expect(validated.config).toMatchObject({
      deploymentId: otherDeploymentId,
      bucketName: "opencode-bazook-" + otherDeploymentId,
      secretsParameterName:
        "/opencode-bazook/" + otherDeploymentId + "/secrets.env",
    });
    expect(validated.context).toEqual({ deploymentId: otherDeploymentId });
  });

  it("accepts numeric-string fields accepted by the infra schema", () => {
    const validated = success({
      backupRetentionDays: "30",
      exposure: "tailscale",
      tailscaleHostname: "box.tail1234.ts.net",
      tailscaleHttpsPort: "8443",
    });
    expect(validated.config.backupRetentionDays).toBe(30);
    expect(validated.config.tailscale?.httpsPort).toBe(8443);
  });

  it("maps explicit request fields, region override, and profile into context", () => {
    const validated = success({
      hostname: "oc.example.com",
      instanceName: "bazook",
      instanceType: "t3.large",
      opencodeVersion: "2.7.0",
      dnsMode: "route53",
      hostedZoneId: "Z1234567890ABC",
      tlsMode: "auto",
      recordName: "bazook.example.com",
      bucketName: "my-bazook-bucket",
      backupRetentionDays: 14,
      exposure: "caddy",
      subnetId: "subnet-0123456789abcdef0",
      region: "us-east-1",
    });
    expect(validated.config).toMatchObject({
      deploymentId,
      hostname: "oc.example.com",
      instanceName: "bazook",
      instanceType: "t3.large",
      opencodeVersion: "2.7.0",
      region: "us-east-1",
      bucketName: "my-bazook-bucket",
      secretsParameterName: "/opencode-bazook/" + deploymentId + "/secrets.env",
      backupRetentionDays: 14,
    });
    expect(validated.region).toBe("us-east-1");
    expect(validated.context).toEqual({
      deploymentId,
      hostname: "oc.example.com",
      instanceName: "bazook",
      instanceType: "t3.large",
      opencodeVersion: "2.7.0",
      dnsMode: "route53",
      hostedZoneId: "Z1234567890ABC",
      tlsMode: "auto",
      recordName: "bazook.example.com",
      bucketName: "my-bazook-bucket",
      backupRetentionDays: 14,
      exposure: "caddy",
      subnetId: "subnet-0123456789abcdef0",
    });
  });

  it("uses the identity default region when request region is absent", () => {
    const defaultChainIdentity: AwsIdentity = {
      profile: null,
      account: identity.account,
      arn: identity.arn,
      defaultRegion: "ap-southeast-2",
    };
    const validated = success({}, defaultChainIdentity);
    expect(validated.region).toBe("ap-southeast-2");
    expect(validated.profile).toBeNull();
    expect(validated.config.region).toBe("ap-southeast-2");
  });

  it("rejects a generated deployment id that is not a lowercase UUID", () => {
    expect(failure({}, identity, "NOT-A-UUID")).toContain("deploymentId");
    expect(
      failure({}, identity, "123E4567-E89B-12D3-A456-426614174000"),
    ).toContain("deploymentId");
  });

  it("rejects cross-field infra validation failures", () => {
    expect(failure({ dnsMode: "route53" })).toContain("hostedZoneId");
    expect(failure({ exposure: "tailscale" })).toContain("tailscaleHostname");
    expect(
      failure({
        exposure: "tailscale",
        tailscaleHostname: "box.tail1234.ts.net",
        tlsMode: "http",
      }),
    ).toContain("tlsMode");
    expect(failure({ exposure: "caddy", tailscaleAccess: "funnel" })).toContain(
      "tailscaleAccess",
    );
  });
});
