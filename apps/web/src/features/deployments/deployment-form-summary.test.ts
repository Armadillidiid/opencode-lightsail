import { describe, expect, it } from "vitest";
import {
  initialDeploymentFormState,
  type DeploymentFormState,
} from "./deployment-form-state.ts";
import {
  summarizeDeploymentAccess,
  summarizeDeploymentRegion,
} from "./deployment-form-summary.ts";

const withFormState = (
  changes: Partial<DeploymentFormState>,
): DeploymentFormState => ({
  ...initialDeploymentFormState,
  ...changes,
});

describe("deployment form summaries", () => {
  it("summarizes access for review with conditional DNS details", () => {
    expect(
      summarizeDeploymentAccess(
        withFormState({
          hostname: "opencode.example.com",
          dnsMode: "route53",
          hostedZoneId: "Z1234567890ABC",
        }),
      ),
    ).toEqual({
      mode: "http",
      heading: "Caddy HTTP",
      exposure: "caddy",
      tlsMode: "http",
    });

    expect(
      summarizeDeploymentAccess(
        withFormState({
          tlsMode: "auto",
          hostname: " opencode.example.com ",
          dnsMode: "manual",
          hostedZoneId: "Z1234567890ABC",
        }),
      ),
    ).toEqual({
      mode: "domain",
      heading: "Caddy Domain",
      exposure: "caddy",
      tlsMode: "auto",
      hostname: "opencode.example.com",
      dnsMode: "manual",
    });

    expect(
      summarizeDeploymentAccess(
        withFormState({
          tlsMode: "auto",
          hostname: " opencode.example.com ",
          dnsMode: "route53",
          hostedZoneId: " Z1234567890ABC ",
        }),
      ),
    ).toEqual({
      mode: "domain",
      heading: "Caddy Domain",
      exposure: "caddy",
      tlsMode: "auto",
      hostname: "opencode.example.com",
      dnsMode: "route53",
      hostedZoneId: "Z1234567890ABC",
    });
  });

  it("summarizes the account default region with an optional fallback", () => {
    expect(summarizeDeploymentRegion(initialDeploymentFormState)).toEqual({
      mode: "default",
      heading: "Account default",
    });
    expect(
      summarizeDeploymentRegion(withFormState({ region: "   " }), "us-east-1"),
    ).toEqual({
      mode: "default",
      heading: "Account default",
      region: "us-east-1",
    });
  });

  it("summarizes a trimmed explicit region override", () => {
    expect(
      summarizeDeploymentRegion(
        withFormState({ region: " eu-west-1 " }),
        "us-east-1",
      ),
    ).toEqual({
      mode: "override",
      heading: "Explicit override",
      region: "eu-west-1",
    });
  });
});
