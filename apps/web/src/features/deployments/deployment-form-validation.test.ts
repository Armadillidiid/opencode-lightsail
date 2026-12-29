import { describe, expect, it } from "vitest";
import { Result } from "effect";
import {
  initialDeploymentFormState,
  type DeploymentFormState,
} from "./deployment-form-state.ts";
import { validateDeploymentFormStep } from "./deployment-form-validation.ts";

const missingHostnameMessage =
  "Enter a hostname for Caddy Domain, such as opencode.example.com.";
const invalidHostnameMessage =
  "Use a bare lowercase hostname without a scheme, such as opencode.example.com.";
const missingHostedZoneIdMessage =
  "Enter a Route 53 hosted zone ID, such as Z1234567890ABC.";
const invalidHostedZoneIdMessage =
  "Use a Route 53 hosted zone ID like Z1234567890ABC.";
const invalidRegionMessage =
  "Use an AWS region code such as us-east-1 (lowercase letters, hyphens, and a trailing number).";
const invalidInstanceTypeMessage =
  "Choose a supported instance type such as t3.medium.";

const withFormState = (
  changes: Partial<DeploymentFormState>,
): DeploymentFormState => ({
  ...initialDeploymentFormState,
  ...changes,
});

const failureErrors = (
  state: DeploymentFormState,
  step: DeploymentFormState["step"],
) => {
  const result = validateDeploymentFormStep(state, step);
  if (Result.isSuccess(result)) {
    throw new Error("expected validation failure");
  }
  return result.failure;
};

describe("deployment form validation", () => {
  it("projects a default credential-free Caddy HTTP request", () => {
    const result = validateDeploymentFormStep(
      initialDeploymentFormState,
      "review",
    );
    expect(Result.isSuccess(result)).toBe(true);
    if (Result.isFailure(result)) {
      throw new Error("expected valid request");
    }
    expect(result.success).toEqual({
      instanceType: "t3.medium",
      exposure: "caddy",
      tlsMode: "http",
    });
  });

  it("projects trimmed Caddy Domain requests with conditional DNS fields", () => {
    const manual = validateDeploymentFormStep(
      withFormState({
        tlsMode: "auto",
        hostname: " opencode.example.com ",
        dnsMode: "manual",
        hostedZoneId: "Z1234567890ABC",
      }),
      "review",
    );
    if (Result.isFailure(manual)) {
      throw new Error("expected valid manual DNS request");
    }
    expect(manual.success).toEqual({
      instanceType: "t3.medium",
      exposure: "caddy",
      tlsMode: "auto",
      hostname: "opencode.example.com",
      dnsMode: "manual",
    });
    expect(manual.success).not.toHaveProperty("hostedZoneId");

    const route53 = validateDeploymentFormStep(
      withFormState({
        tlsMode: "auto",
        hostname: " opencode.example.com ",
        dnsMode: "route53",
        hostedZoneId: " Z1234567890ABC ",
      }),
      "review",
    );
    if (Result.isFailure(route53)) {
      throw new Error("expected valid Route 53 request");
    }
    expect(route53.success).toEqual({
      instanceType: "t3.medium",
      exposure: "caddy",
      tlsMode: "auto",
      hostname: "opencode.example.com",
      dnsMode: "route53",
      hostedZoneId: "Z1234567890ABC",
    });
  });

  it("trims instance type and omits a blank region request field", () => {
    const state = withFormState({
      instanceType: " t3.large ",
      region: "   ",
    });
    const size = validateDeploymentFormStep(state, "size");
    if (Result.isFailure(size)) {
      throw new Error("expected valid size step");
    }
    expect(size.success).toEqual({ instanceType: "t3.large" });

    const review = validateDeploymentFormStep(state, "review");
    if (Result.isFailure(review)) {
      throw new Error("expected valid review step");
    }
    expect(review.success).toEqual({
      instanceType: "t3.large",
      exposure: "caddy",
      tlsMode: "http",
    });
    expect(review.success).not.toHaveProperty("region");
  });

  it("reports missing domain fields before schema validation", () => {
    const errors = failureErrors(
      withFormState({
        tlsMode: "auto",
        hostname: " ",
        dnsMode: "route53",
        hostedZoneId: "",
      }),
      "access",
    );
    expect(errors).toEqual([
      { field: "hostname", message: missingHostnameMessage },
      { field: "hostedZoneId", message: missingHostedZoneIdMessage },
    ]);
  });

  it("maps schema failures to field-specific guidance", () => {
    expect(
      failureErrors(
        withFormState({
          tlsMode: "auto",
          hostname: "https://opencode.example.com",
        }),
        "access",
      ),
    ).toEqual([{ field: "hostname", message: invalidHostnameMessage }]);

    expect(
      failureErrors(
        withFormState({
          tlsMode: "auto",
          hostname: "opencode.example.com",
          dnsMode: "route53",
          hostedZoneId: "not-a-zone",
        }),
        "access",
      ),
    ).toEqual([{ field: "hostedZoneId", message: invalidHostedZoneIdMessage }]);

    expect(
      failureErrors(withFormState({ instanceType: "not an instance" }), "size"),
    ).toEqual([{ field: "instanceType", message: invalidInstanceTypeMessage }]);

    expect(
      failureErrors(withFormState({ region: "not-a-region" }), "region"),
    ).toEqual([{ field: "region", message: invalidRegionMessage }]);
  });

  it("deduplicates field errors when required and schema failures overlap", () => {
    const errors = failureErrors(
      withFormState({
        tlsMode: "auto",
        hostname: "",
        dnsMode: "route53",
        hostedZoneId: "not-a-zone",
      }),
      "review",
    );
    expect(errors).toEqual([
      { field: "hostname", message: missingHostnameMessage },
      { field: "hostedZoneId", message: invalidHostedZoneIdMessage },
    ]);
  });
});
