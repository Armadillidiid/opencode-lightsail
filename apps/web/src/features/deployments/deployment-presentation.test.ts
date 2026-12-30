import { describe, expect, it } from "vitest";
import {
  deploymentFailureContext,
  deploymentOutputEntries,
  deploymentProgressPresentation,
  safeDeploymentUrl,
} from "./deployment-presentation.ts";

const outputs = {
  PublicIp: "203.0.113.10",
  BucketName: "opencode-bazook-123456789012",
  Hostname: "opencode.example.com",
  InstanceName: "opencode-bazook",
  OpenCodeUrl: "https://opencode.example.com",
};

describe("deployment presentation", () => {
  it("maps deployment status and phase to one progress label with badge variant", () => {
    const cases = [
      ["queued", "queued", "Queued", "secondary"],
      ["queued", "finalizing", "Queued", "secondary"],
      ["running", "queued", "Starting up", "secondary"],
      ["running", "bootstrapping", "Preparing AWS account", "secondary"],
      ["running", "synthesizing", "Preparing deployment", "secondary"],
      ["running", "deploying", "Creating your server", "secondary"],
      ["running", "finalizing", "Finishing up", "secondary"],
      ["succeeded", "queued", "Ready", "default"],
      ["succeeded", "finalizing", "Ready", "default"],
      ["failed", "queued", "Failed", "destructive"],
      ["failed", "deploying", "Failed", "destructive"],
    ] as const;

    for (const [status, phase, label, variant] of cases) {
      expect(deploymentProgressPresentation({ status, phase })).toEqual({
        label,
        variant,
      });
    }
  });

  it("maps deployment failure kinds to friendly context", () => {
    expect(deploymentFailureContext("bootstrap")).toBe(
      "Failed while preparing the AWS account.",
    );
    expect(deploymentFailureContext("synth")).toBe(
      "Failed while preparing the deployment.",
    );
    expect(deploymentFailureContext("deploy")).toBe(
      "Failed while creating your server.",
    );
    expect(deploymentFailureContext("outputs")).toBe(
      "Your server was created, but its details could not be retrieved.",
    );
    expect(deploymentFailureContext("delete")).toBe(
      "Failed while removing the deployment.",
    );
    expect(deploymentFailureContext(undefined)).toBeUndefined();
  });

  it("accepts only http and https deployment URLs", () => {
    expect(safeDeploymentUrl("https://opencode.example.com")).toBe(
      "https://opencode.example.com",
    );
    expect(safeDeploymentUrl("http://opencode.example.com")).toBe(
      "http://opencode.example.com",
    );
    expect(safeDeploymentUrl("javascript:alert(1)")).toBeUndefined();
    expect(safeDeploymentUrl("ftp://opencode.example.com")).toBeUndefined();
    expect(safeDeploymentUrl("not a url")).toBeUndefined();
  });

  it("builds output entries in field order with a safe OpenCode link", () => {
    const entries = deploymentOutputEntries(outputs);
    expect(entries.map((entry) => entry.key)).toEqual([
      "OpenCodeUrl",
      "PublicIp",
      "Hostname",
      "InstanceName",
      "BucketName",
    ]);
    expect(entries[0]).toEqual({
      key: "OpenCodeUrl",
      label: "OpenCode URL",
      value: "https://opencode.example.com",
      href: "https://opencode.example.com",
    });
    expect(entries[1]).toEqual({
      key: "PublicIp",
      label: "Public IP",
      value: "203.0.113.10",
    });
    expect(entries.slice(1).every((entry) => !("href" in entry))).toBe(true);
  });

  it("omits href for unsafe or empty output values", () => {
    const unsafeOutputs = {
      ...outputs,
      OpenCodeUrl: "javascript:alert(1)",
      PublicIp: "",
    };
    const entries = deploymentOutputEntries(unsafeOutputs);
    expect(entries[0]).toEqual({
      key: "OpenCodeUrl",
      label: "OpenCode URL",
      value: "javascript:alert(1)",
    });
    expect(entries[0]).not.toHaveProperty("href");
    expect(entries[1]).toEqual({
      key: "PublicIp",
      label: "Public IP",
      value: "",
    });
  });
});
