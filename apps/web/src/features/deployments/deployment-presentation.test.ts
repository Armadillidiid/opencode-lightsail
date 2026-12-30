import { describe, expect, it } from "vitest";
import {
  deploymentOutputEntries,
  deploymentPhaseLabel,
  deploymentStatusLabel,
  deploymentStatusVariant,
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
  it("maps deployment statuses to labels and badge variants", () => {
    expect(deploymentStatusLabel("queued")).toBe("Queued");
    expect(deploymentStatusLabel("running")).toBe("Running");
    expect(deploymentStatusLabel("succeeded")).toBe("Succeeded");
    expect(deploymentStatusLabel("failed")).toBe("Failed");

    expect(deploymentStatusVariant("queued")).toBe("secondary");
    expect(deploymentStatusVariant("running")).toBe("secondary");
    expect(deploymentStatusVariant("succeeded")).toBe("default");
    expect(deploymentStatusVariant("failed")).toBe("destructive");
  });

  it("maps deployment phases to labels", () => {
    expect(deploymentPhaseLabel("queued")).toBe("Queued");
    expect(deploymentPhaseLabel("bootstrapping")).toBe("Bootstrapping");
    expect(deploymentPhaseLabel("synthesizing")).toBe("Synthesizing");
    expect(deploymentPhaseLabel("deploying")).toBe("Deploying");
    expect(deploymentPhaseLabel("finalizing")).toBe("Finalizing");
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
