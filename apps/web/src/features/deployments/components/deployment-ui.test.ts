import type { DeploymentSnapshot } from "@opencode-bazook/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeploymentProgressView } from "../DeploymentProgressView.tsx";
import { initialDeploymentProgressState } from "../deployment-progress.ts";
import { AccessStep, type AccessStepProps } from "./AccessStep.tsx";
import { DeploymentIdentityCard } from "./DeploymentIdentityCard.tsx";
import { RegionStep } from "./RegionStep.tsx";
import { ReviewStep } from "./ReviewStep.tsx";

const noop = () => {};

const snapshot = (
  overrides: Partial<DeploymentSnapshot> = {},
): DeploymentSnapshot => ({
  id: "123e4567-e89b-12d3-a456-426614174000",
  stackId: "OpenCodeBazook-123e4567-e89b-12d3-a456-426614174000",
  status: "running",
  phase: "deploying",
  createdAt: "2026-01-01T00:00:00.000Z",
  startedAt: "2026-01-01T00:00:01.000Z",
  finishedAt: null,
  lastSeq: 1,
  truncated: false,
  events: [
    {
      seq: 1,
      timestamp: "2026-01-01T00:00:02.000Z",
      level: "info",
      message: "Deploying stack",
    },
  ],
  passwordReveal: { available: false, reason: "not_succeeded" },
  deletion: {
    state: "none",
    startedAt: null,
    finishedAt: null,
  },
  ...overrides,
});

const renderAccess = (overrides: Partial<AccessStepProps> = {}): string =>
  renderToStaticMarkup(
    createElement(AccessStep, {
      accessMode: "domain",
      hostname: "",
      hostnameError: "Enter a hostname",
      dnsMode: "route53",
      hostedZoneId: "",
      hostedZoneIdError: "Enter a hosted zone",
      onSelectAccessMode: noop,
      onHostnameChange: noop,
      onDnsModeChange: noop,
      onHostedZoneIdChange: noop,
      ...overrides,
    }),
  );

describe("deployment step components", () => {
  it("renders domain-only access fields with field-level error wiring", () => {
    const html = renderAccess();

    expect(html).toContain('id="access-hostname"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="access-hostname-error"');
    expect(html).toContain("Enter a hostname");
    expect(html).toContain('aria-label="DNS mode"');
    expect(html).toContain('id="access-hosted-zone-id"');
    expect(html).toContain('aria-describedby="access-hosted-zone-id-error"');
    expect(html).toContain("Route 53 hosted zone ID");
  });

  it("hides domain fields when Caddy HTTP is selected", () => {
    const html = renderAccess({ accessMode: "http" });

    expect(html).not.toContain('id="access-hostname"');
    expect(html).not.toContain('id="access-hosted-zone-id"');
    expect(html).not.toContain('aria-label="DNS mode"');
  });

  it("shows identity failure recovery in the region step", () => {
    const html = renderToStaticMarkup(
      createElement(RegionStep, {
        identityState: {
          status: "failure",
          message: "Local connector unreachable. Retry.",
        },
        region: "",
        regionSummary: { mode: "default", heading: "Account default" },
        onChangeRegion: noop,
        onUseDefaultRegion: noop,
        onRetryIdentity: noop,
      }),
    );

    expect(html).toContain("Could not load the account region");
    expect(html).toContain("Local connector unreachable");
    expect(html).toContain("Retry");
    expect(html).toContain('id="region-override"');
  });

  it("renders the review summary and identity blocker", () => {
    const html = renderToStaticMarkup(
      createElement(ReviewStep, {
        instanceType: "t3.large",
        selectedInstancePreset: {
          id: "large",
          name: "Large",
          instanceType: "t3.large",
          vcpu: 2,
          memoryGiB: 8,
          diskGiB: 80,
          hourlyUsd: 0.0832,
          monthlyUsd: 60.74,
          recommended: false,
          rationale: "More headroom for heavier sessions and builds.",
        },
        accessSummary: {
          mode: "http",
          heading: "Caddy HTTP",
          exposure: "caddy",
          tlsMode: "http",
        },
        regionSummary: {
          mode: "default",
          heading: "Account default",
          region: "us-east-1",
        },
        identityState: { status: "failure", message: "unreachable" },
        submitFailure: undefined,
      }),
    );

    expect(html).toContain("Large");
    expect(html).toContain("t3.large");
    expect(html).toContain("Caddy HTTP");
    expect(html).toContain("Account default");
    expect(html).toContain("Region omitted from the deployment request");
    expect(html).toContain("Each deployment creates its own stack");
    expect(html).toContain("OpenCodeBazook-&lt;deploymentId&gt;");
    expect(html).toContain("/opencode-bazook/&lt;deploymentId&gt;/secrets.env");
    expect(html).not.toContain("/opencode-bazook/opencode-bazook/secrets.env");
    expect(html).toContain("Account identity unavailable");
  });

  it("renders identity loading and failure states", () => {
    const loadingHtml = renderToStaticMarkup(
      createElement(DeploymentIdentityCard, {
        state: { status: "loading" },
        onRetry: noop,
      }),
    );
    expect(loadingHtml).toContain("Loading AWS identity");

    const failureHtml = renderToStaticMarkup(
      createElement(DeploymentIdentityCard, {
        state: { status: "failure", message: "identity unavailable" },
        onRetry: noop,
      }),
    );
    expect(failureHtml).toContain("Could not load AWS identity");
    expect(failureHtml).toContain("identity unavailable");
    expect(failureHtml).toContain("Retry");
  });
});

describe("deployment progress view error states", () => {
  it("renders a load failure with retry when no snapshot is available", () => {
    const html = renderToStaticMarkup(
      createElement(DeploymentProgressView, {
        id: "dep-1",
        progress: {
          ...initialDeploymentProgressState,
          loading: false,
          requestError: "connector unavailable",
        },
        onRetry: noop,
        onBackToList: noop,
        onNewDeployment: noop,
        onRevealPassword: async () => ({ password: "revealed-secret" }),
        onDelete: noop,
      }),
    );

    expect(html).toContain("Could not load deployment");
    expect(html).toContain("connector unavailable");
    expect(html).toContain("Retry");
  });

  it("keeps the last snapshot visible when live updates pause", () => {
    const html = renderToStaticMarkup(
      createElement(DeploymentProgressView, {
        id: "dep-1",
        progress: {
          snapshot: snapshot(),
          loading: false,
          polling: false,
          requestError: "polling failed",
        },
        onRetry: noop,
        onBackToList: noop,
        onNewDeployment: noop,
        onRevealPassword: async () => ({ password: "revealed-secret" }),
        onDelete: noop,
      }),
    );

    expect(html).toContain("Live updates paused");
    expect(html).toContain("polling failed");
    expect(html).toContain("Deploying stack");
    expect(html).toContain("Creating your server");
    expect(html).not.toContain("Current phase");
    expect(html).not.toContain("(deploying)");
  });

  it("renders derived progress labels and friendly failure context without raw enums", () => {
    const render = (current: DeploymentSnapshot): string =>
      renderToStaticMarkup(
        createElement(DeploymentProgressView, {
          id: current.id,
          progress: {
            snapshot: current,
            loading: false,
            polling: false,
            requestError: undefined,
          },
          onRetry: noop,
          onBackToList: noop,
          onNewDeployment: noop,
          onRevealPassword: async () => ({ password: "revealed-secret" }),
          onDelete: noop,
        }),
      );

    const succeeded = render(
      snapshot({ status: "succeeded", phase: "finalizing" }),
    );
    expect(succeeded).toContain("Ready");
    expect(succeeded).not.toContain("Finalizing");
    expect(succeeded).not.toContain("(finalizing)");
    expect(succeeded).not.toContain("Current phase");

    const running = render(
      snapshot({ status: "running", phase: "finalizing" }),
    );
    expect(running).toContain("Finishing up");
    expect(running).not.toContain("Finalizing");
    expect(running).not.toContain("(finalizing)");
    expect(running).not.toContain("Current phase");

    const failed = render(
      snapshot({
        status: "failed",
        phase: "deploying",
        error: {
          message: "Outputs missing",
          kind: "outputs",
        },
      }),
    );
    expect(failed).toContain("Failed");
    expect(failed).toContain(
      "Your server was created, but its details could not be retrieved.",
    );
    expect(failed).not.toContain("Failure stage");
    expect(failed).not.toContain("outputs");
    expect(failed).not.toContain("(deploying)");
    expect(failed).not.toContain("Current phase");
  });

  it("shows Delete only for deletable terminal deployments and renders deletion states", () => {
    const render = (current: DeploymentSnapshot): string =>
      renderToStaticMarkup(
        createElement(DeploymentProgressView, {
          id: current.id,
          progress: {
            snapshot: current,
            loading: false,
            polling: false,
            requestError: undefined,
          },
          onRetry: noop,
          onBackToList: noop,
          onNewDeployment: noop,
          onRevealPassword: async () => ({ password: "revealed-secret" }),
          onDelete: noop,
        }),
      );

    const running = render(snapshot());
    expect(running).not.toContain("Delete deployment");

    const succeeded = render(
      snapshot({ status: "succeeded", phase: "finalizing" }),
    );
    expect(succeeded).toContain("Delete deployment");

    const failed = render(snapshot({ status: "failed", phase: "deploying" }));
    expect(failed).toContain("Delete deployment");

    const deleting = render(
      snapshot({
        status: "succeeded",
        phase: "finalizing",
        deletion: {
          state: "deleting",
          startedAt: "2026-01-01T00:00:03.000Z",
          finishedAt: null,
        },
      }),
    );
    expect(deleting).toContain("Deleting stack");
    expect(deleting).toContain("CloudFormation stack deletion is in progress");
    expect(deleting).toContain("2026-01-01T00:00:03.000Z");
    expect(deleting).not.toContain("Delete deployment");

    const deleted = render(
      snapshot({
        status: "succeeded",
        phase: "finalizing",
        deletion: {
          state: "deleted",
          startedAt: "2026-01-01T00:00:03.000Z",
          finishedAt: "2026-01-01T00:00:04.000Z",
        },
      }),
    );
    expect(deleted).toContain("Deployment deleted");
    expect(deleted).toContain("2026-01-01T00:00:04.000Z");
    expect(deleted).not.toContain("Delete deployment");

    const deletionFailed = render(
      snapshot({
        status: "succeeded",
        phase: "finalizing",
        deletion: {
          state: "failed",
          startedAt: "2026-01-01T00:00:03.000Z",
          finishedAt: "2026-01-01T00:00:04.000Z",
          error: { message: "Stack deletion failed: denied", kind: "delete" },
        },
      }),
    );
    expect(deletionFailed).toContain("Deletion failed");
    expect(deletionFailed).toContain("Stack deletion failed: denied");
    expect(deletionFailed).toContain("Delete deployment");
  });

  it("renders back-to-list and new-deployment actions in the details header", () => {
    const html = renderToStaticMarkup(
      createElement(DeploymentProgressView, {
        id: "dep-1",
        progress: initialDeploymentProgressState,
        onRetry: noop,
        onBackToList: noop,
        onNewDeployment: noop,
        onRevealPassword: async () => ({ password: "revealed-secret" }),
        onDelete: noop,
      }),
    );

    expect(html).toContain("Back to list");
    expect(html).toContain("New deployment");
  });
});
