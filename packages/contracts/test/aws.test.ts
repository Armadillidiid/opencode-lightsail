import { describe, expect, it } from "vitest";
import { Schema } from "effect";
import { Api, AwsIdentity } from "../src/index.ts";

describe("AWS identity contract", () => {
  it("exports a domain-qualified AwsIdentity schema", () => {
    expect(AwsIdentity.ast.annotations?.identifier).toBe(
      "Connector.AwsIdentity",
    );
    expect(
      Schema.decodeUnknownSync(AwsIdentity)({
        profile: "dev",
        account: "123456789012",
        arn: "arn:aws:iam::123456789012:user/operator",
        defaultRegion: "eu-west-2",
      }),
    ).toEqual({
      profile: "dev",
      account: "123456789012",
      arn: "arn:aws:iam::123456789012:user/operator",
      defaultRegion: "eu-west-2",
    });
    expect(
      Schema.decodeUnknownSync(AwsIdentity)({
        profile: null,
        account: "123456789012",
        arn: "arn:aws:iam::123456789012:user/operator",
        defaultRegion: "eu-west-2",
      }).profile,
    ).toBeNull();
  });

  it("exposes GET /aws/identity on the authenticated connector group", () => {
    const endpoint = Api.groups.connector.endpoints.awsIdentity;
    expect(endpoint.path).toBe("/aws/identity");
    expect([...endpoint.success][0].ast.annotations?.identifier).toBe(
      AwsIdentity.ast.annotations?.identifier,
    );
  });
});
