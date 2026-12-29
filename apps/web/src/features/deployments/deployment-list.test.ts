import type { DeploymentSummary } from "@opencode-bazook/contracts";
import { describe, expect, it } from "vitest";
import { sortDeploymentSummaries } from "./deployment-list.ts";
import {
  deploymentDetailsPath,
  deploymentListTarget,
  deploymentProgressTarget,
  newDeploymentTarget,
} from "./deployment-routes.ts";

const summary = (id: string, createdAt: string): DeploymentSummary => ({
  id,
  stackId: `OpenCodeBazook-${id}`,
  status: "succeeded",
  phase: "finalizing",
  createdAt,
  startedAt: null,
  finishedAt: null,
  lastSeq: 0,
  truncated: false,
  deletion: {
    state: "none",
    startedAt: null,
    finishedAt: null,
  },
});

describe("deployment list ordering", () => {
  it("sorts deployment summaries newest first", () => {
    const oldest = summary("older", "2026-01-01T00:00:00.000Z");
    const newest = summary("newer", "2026-03-01T00:00:00.000Z");
    const middle = summary("middle", "2026-02-01T00:00:00.000Z");

    expect(
      sortDeploymentSummaries([oldest, newest, middle]).map((item) => item.id),
    ).toEqual(["newer", "middle", "older"]);
  });
});

describe("deployment route navigation targets", () => {
  it("targets the list, the new form, and deployment details", () => {
    expect(deploymentListTarget()).toEqual({ to: "/" });
    expect(newDeploymentTarget()).toEqual({ to: "/new" });
    expect(deploymentProgressTarget("deployment-123")).toEqual({
      to: "/deployments/$id",
      params: { id: "deployment-123" },
    });
    expect(deploymentDetailsPath("deployment-123")).toBe(
      "/deployments/deployment-123",
    );
  });
});
