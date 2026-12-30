import type {
  DeploymentEvent,
  DeploymentSnapshot,
} from "@opencode-bazook/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeploymentProgressView } from "./DeploymentProgressView.tsx";
import {
  initialDeploymentProgressState,
  type DeploymentProgressState,
} from "./deployment-progress.ts";

const event = (
  seq: number,
  message: string,
  level: DeploymentEvent["level"] = "info",
): DeploymentEvent => ({
  seq,
  timestamp: "2026-01-01T00:00:" + String(seq).padStart(2, "0") + ".000Z",
  level,
  message,
});

const testDeploymentId = "123e4567-e89b-12d3-a456-426614174000";
const testStackId = "OpenCodeBazook-" + testDeploymentId;

const snapshot = (
  overrides: Partial<DeploymentSnapshot> = {},
): DeploymentSnapshot => ({
  id: testDeploymentId,
  stackId: testStackId,
  status: "running",
  phase: "synthesizing",
  createdAt: "2026-01-01T00:00:00.000Z",
  startedAt: "2026-01-01T00:00:01.000Z",
  finishedAt: null,
  lastSeq: 0,
  truncated: false,
  events: [],
  passwordReveal: { available: false, reason: "not_succeeded" },
  deletion: {
    state: "none",
    startedAt: null,
    finishedAt: null,
  },
  ...overrides,
});

const outputs = {
  PublicIp: "203.0.113.10",
  BucketName: "opencode-bazook-123456789012",
  Hostname: "opencode.example.com",
  InstanceName: "opencode-bazook",
  OpenCodeUrl: "https://opencode.example.com",
};

const renderView = (progress: DeploymentProgressState): string =>
  renderToStaticMarkup(
    createElement(DeploymentProgressView, {
      id: "dep-1",
      progress,
      onRetry: () => {},
      onBackToList: () => {},
      onNewDeployment: () => {},
      onRevealPassword: async () => ({ password: "revealed-secret" }),
      onDelete: () => {},
    }),
  );

describe("deployment progress rendering", () => {
  it("shows terminal failure details with friendly failure context", () => {
    const html = renderView({
      snapshot: snapshot({
        status: "failed",
        phase: "deploying",
        lastSeq: 2,
        events: [event(1, "queued"), event(2, "Bootstrap failed", "error")],
        error: {
          message: "Bootstrap failed: credentials rejected",
          kind: "bootstrap",
        },
      }),
      loading: false,
      polling: false,
      requestError: undefined,
    });

    expect(html).toContain("Failed");
    expect(html).toContain("Deployment failed");
    expect(html).toContain("Bootstrap failed: credentials rejected");
    expect(html).toContain("Failed while preparing the AWS account.");
    expect(html).not.toContain("Current phase");
    expect(html).not.toContain("Failure stage");
    expect(html).not.toContain("Deploying");
    expect(html).not.toContain("(deploying)");
  });

  it("renders successful deployment outputs with a clickable OpenCode URL", () => {
    const html = renderView({
      snapshot: snapshot({
        status: "succeeded",
        phase: "finalizing",
        lastSeq: 1,
        events: [event(1, "Deployment succeeded")],
        outputs,
        finishedAt: "2026-01-01T00:01:00.000Z",
      }),
      loading: false,
      polling: false,
      requestError: undefined,
    });

    expect(html).toContain("Ready");
    expect(html).not.toContain("Finalizing");
    expect(html).not.toContain("(finalizing)");
    expect(html).not.toContain("Current phase");
    expect(html).toContain("Deployment outputs");
    expect(html).toContain('href="https://opencode.example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noreferrer noopener"');
    expect(html).toContain(">https://opencode.example.com</a>");
    for (const value of Object.values(outputs)) {
      expect(html).toContain(value);
    }
    expect(html).toContain("Public IP");
    expect(html).toContain("Bucket name");
    expect(html).toContain(testStackId);
  });

  it("renders events in sequence order without duplicates", () => {
    const html = renderView({
      snapshot: snapshot({
        status: "running",
        phase: "synthesizing",
        lastSeq: 2,
        events: [
          event(2, "event-second"),
          event(1, "event-first"),
          event(2, "event-second"),
        ],
      }),
      loading: false,
      polling: true,
      requestError: undefined,
    });

    const firstIndex = html.indexOf("event-first");
    const secondIndex = html.indexOf("event-second");
    expect(firstIndex).toBeGreaterThan(-1);
    expect(secondIndex).toBeGreaterThan(firstIndex);
    expect(html.split("event-second")).toHaveLength(2);
    expect(html).toContain("#1");
    expect(html).toContain("#2");
    expect(html).toContain("Preparing deployment");
    expect(html).not.toContain("Synthesizing");
    expect(html).not.toContain("(synthesizing)");
  });

  it("does not link unsafe OpenCode URLs", () => {
    const unsafeOutputs = { ...outputs, OpenCodeUrl: "javascript:alert(1)" };
    const html = renderView({
      snapshot: snapshot({
        status: "succeeded",
        phase: "finalizing",
        lastSeq: 1,
        outputs: unsafeOutputs,
      }),
      loading: false,
      polling: false,
      requestError: undefined,
    });

    expect(html).not.toContain('href="javascript:alert(1)"');
    expect(html).toContain("javascript:alert(1)");
    expect(html).toContain("Ready");
    expect(html).not.toContain("Finalizing");
    expect(html).not.toContain("(finalizing)");
  });

  it("shows the initial loading state", () => {
    const html = renderView(initialDeploymentProgressState);
    expect(html).toContain("Loading deployment snapshot");
  });
});
