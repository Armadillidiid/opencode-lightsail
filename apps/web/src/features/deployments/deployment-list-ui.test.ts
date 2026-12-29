import type { DeploymentSummary } from "@opencode-bazook/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeploymentListView } from "./DeploymentListView.tsx";
import type { DeploymentListState } from "./deployment-list.ts";

const noop = () => {};

const summary = (
  id: string,
  createdAt: string,
  overrides: Partial<DeploymentSummary> = {},
): DeploymentSummary => ({
  id,
  stackId: `OpenCodeBazook-${id}`,
  status: "running",
  phase: "deploying",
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
  ...overrides,
});

const renderList = (state: DeploymentListState): string =>
  renderToStaticMarkup(
    createElement(DeploymentListView, {
      state,
      onRetry: noop,
      onCreate: noop,
      onOpenDeployment: noop,
      onDelete: noop,
    }),
  );

describe("deployment list view", () => {
  it("renders a loading state while the first request is in flight", () => {
    const html = renderList({
      deployments: undefined,
      loading: true,
      requestError: undefined,
    });

    expect(html).toContain("Loading deployments");
    expect(html).toContain("Loading deployments…");
    expect(html).not.toContain("No deployments yet");
  });

  it("renders a failure with retry guidance", () => {
    const html = renderList({
      deployments: undefined,
      loading: false,
      requestError: "Local connector unreachable: Start the Local connector.",
    });

    expect(html).toContain("Could not load deployments");
    expect(html).toContain("Local connector unreachable");
    expect(html).toContain("Retry");
  });

  it("renders an empty state with a create button", () => {
    const html = renderList({
      deployments: [],
      loading: false,
      requestError: undefined,
    });

    expect(html).toContain("No deployments yet");
    expect(html).toContain("New deployment");
    expect(html).not.toContain("Loading deployments");
  });

  it("renders newest-first row cards with status, phase, stack, created time, id, and details links", () => {
    const older = summary(
      "11111111-1111-1111-1111-111111111111",
      "2026-01-01T00:00:00.000Z",
      {
        status: "failed",
        phase: "deploying",
      },
    );
    const newer = summary(
      "22222222-2222-2222-2222-222222222222",
      "2026-02-01T00:00:00.000Z",
      {
        status: "succeeded",
        phase: "finalizing",
      },
    );

    const html = renderList({
      deployments: [older, newer],
      loading: false,
      requestError: undefined,
    });

    expect(html).toContain("New deployment");
    expect(html).toContain("Succeeded");
    expect(html).toContain("Finalizing");
    expect(html).toContain("Failed");
    expect(html).toContain("Deploying");
    expect(html).toContain(newer.stackId);
    expect(html).toContain(newer.createdAt);
    expect(html).toContain(newer.id);
    expect(html).toContain(older.stackId);
    expect(html).toContain(older.id);
    expect(html).toContain(`href="/deployments/${newer.id}"`);
    expect(html).toContain(`href="/deployments/${older.id}"`);
    expect(html.indexOf(newer.id)).toBeLessThan(html.indexOf(older.id));
    expect(html).toContain(
      'aria-label="Actions for deployment ' + newer.id + '"',
    );
    expect(html).toContain(
      'aria-label="Actions for deployment ' + older.id + '"',
    );
  });

  it("renders a live Deleting state and spinner while deletion is in progress", () => {
    const deleting = summary(
      "33333333-3333-3333-3333-333333333333",
      "2026-03-01T00:00:00.000Z",
      {
        status: "succeeded",
        phase: "finalizing",
        deletion: {
          state: "deleting",
          startedAt: "2026-03-01T00:01:00.000Z",
          finishedAt: null,
        },
      },
    );

    const html = renderList({
      deployments: [deleting],
      loading: false,
      requestError: undefined,
    });

    expect(html).toContain("Deleting");
    expect(html).toContain('aria-label="Deleting deployment"');
    expect(html).toContain(deleting.id);
  });

  it("renders the deletion failure message on the row so deletion can be retried", () => {
    const failedDeletion = summary(
      "44444444-4444-4444-4444-444444444444",
      "2026-04-01T00:00:00.000Z",
      {
        status: "succeeded",
        phase: "finalizing",
        deletion: {
          state: "failed",
          startedAt: "2026-04-01T00:01:00.000Z",
          finishedAt: "2026-04-01T00:02:00.000Z",
          error: { message: "Stack deletion failed: denied", kind: "delete" },
        },
      },
    );

    const html = renderList({
      deployments: [failedDeletion],
      loading: false,
      requestError: undefined,
    });

    expect(html).toContain("Deletion failed");
    expect(html).toContain("Stack deletion failed: denied");
  });
});
