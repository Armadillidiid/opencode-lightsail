// @vitest-environment happy-dom
import { RegistryContext } from "@effect/atom-react";
import type { DeploymentSummary } from "@opencode-bazook/contracts";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deferred } from "../../../test/async.ts";
import {
  createConnectorTestHarness,
  jsonResponse,
  testConnectorToken as token,
  type ConnectorTestHarness,
} from "../../../test/connector-harness.ts";
import { findButtonByText } from "../../../test/dom.ts";
import { act, render, waitForText } from "../../../test/render.ts";
import { DeploymentListView } from "./DeploymentListView.tsx";
import { useDeploymentList } from "./hooks/use-deployment-list.ts";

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

type ConnectorAtoms = ConnectorTestHarness["atoms"];

const ListProbe = ({
  atom,
  onCreate,
  onOpenDeployment,
}: {
  readonly atom: ConnectorAtoms["listDeploymentsAtom"];
  readonly onCreate: () => void;
  readonly onOpenDeployment: (id: string) => void;
}) => {
  const { state, retry } = useDeploymentList(atom);
  return createElement(DeploymentListView, {
    state,
    onRetry: retry,
    onCreate,
    onOpenDeployment,
    onDelete: () => {},
  });
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("deployment list interactions", () => {
  it("loads deployment summaries, renders rows, and opens row and create actions", async () => {
    const pending = deferred<Response>();
    const older = summary(
      "11111111-1111-1111-1111-111111111111",
      "2026-01-01T00:00:00.000Z",
    );
    const newer = summary(
      "22222222-2222-2222-2222-222222222222",
      "2026-02-01T00:00:00.000Z",
      { status: "succeeded", phase: "finalizing" },
    );
    const { atoms, registry, requests } = createConnectorTestHarness(
      () => pending.promise,
    );
    const onCreate = vi.fn();
    const onOpenDeployment = vi.fn();
    try {
      await using screen = await render(
        createElement(
          RegistryContext.Provider,
          { value: registry },
          createElement(ListProbe, {
            atom: atoms.listDeploymentsAtom,
            onCreate,
            onOpenDeployment,
          }),
        ),
      );
      const { container } = screen;
      expect(container.textContent).toContain("Loading deployments");
      expect(requests).toHaveLength(1);
      expect(requests[0]?.url).toBe("http://127.0.0.1:48456/deployments");
      expect(requests[0]?.method).toBe("GET");
      expect(requests[0]?.authorization).toBe(`Bearer ${token}`);

      await act(async () => {
        pending.resolve(jsonResponse([older, newer]));
        await pending.promise;
      });
      await waitForText(container, newer.id);
      expect(container.textContent).toContain(older.id);
      const renderedText = container.textContent;
      expect(renderedText.indexOf(newer.id)).toBeLessThan(
        renderedText.indexOf(older.id),
      );

      const link = container.querySelector(
        `a[href="/deployments/${newer.id}"]`,
      );
      if (!(link instanceof HTMLAnchorElement)) {
        throw new Error("Deployment details link not found");
      }
      await act(async () => {
        link.click();
      });
      expect(onOpenDeployment).toHaveBeenCalledWith(newer.id);

      await act(async () => {
        findButtonByText(container, "New deployment").click();
      });
      expect(onCreate).toHaveBeenCalledTimes(1);
    } finally {
      registry.dispose();
    }
  });

  it("shows a list failure and retries into a populated list", async () => {
    const recovered = summary(
      "33333333-3333-3333-3333-333333333333",
      "2026-03-01T00:00:00.000Z",
      { status: "succeeded", phase: "finalizing" },
    );
    let calls = 0;
    const { atoms, registry, requests } = createConnectorTestHarness(() => {
      calls += 1;
      if (calls === 1) {
        return new Response("boom", { status: 500 });
      }
      return jsonResponse([recovered]);
    });
    try {
      await using screen = await render(
        createElement(
          RegistryContext.Provider,
          { value: registry },
          createElement(ListProbe, {
            atom: atoms.listDeploymentsAtom,
            onCreate: () => {},
            onOpenDeployment: () => {},
          }),
        ),
      );
      const { container } = screen;
      await waitForText(container, "Could not load deployments");
      expect(requests).toHaveLength(1);

      await act(async () => {
        findButtonByText(container, "Retry").click();
      });
      await waitForText(container, recovered.id);
      expect(requests).toHaveLength(2);
      expect(container.textContent.includes("Could not load deployments")).toBe(
        false,
      );
    } finally {
      registry.dispose();
    }
  });

  it("refreshes on mount and remount without dropping the Connector session", async () => {
    const first = summary(
      "44444444-4444-4444-4444-444444444444",
      "2026-01-01T00:00:00.000Z",
    );
    const second = summary(
      "55555555-5555-5555-5555-555555555555",
      "2026-02-01T00:00:00.000Z",
    );
    let calls = 0;
    const { atoms, registry, fake, requests } = createConnectorTestHarness(
      () => {
        calls += 1;
        return jsonResponse(calls === 1 ? [first] : [second]);
      },
    );
    try {
      await using firstRender = await render(
        createElement(
          RegistryContext.Provider,
          { value: registry },
          createElement(ListProbe, {
            atom: atoms.listDeploymentsAtom,
            onCreate: () => {},
            onOpenDeployment: () => {},
          }),
        ),
      );
      await waitForText(firstRender.container, first.id);
      expect(requests).toHaveLength(1);
      await firstRender.unmount();

      await using secondRender = await render(
        createElement(
          RegistryContext.Provider,
          { value: registry },
          createElement(ListProbe, {
            atom: atoms.listDeploymentsAtom,
            onCreate: () => {},
            onOpenDeployment: () => {},
          }),
        ),
      );
      await waitForText(secondRender.container, second.id);
      expect(requests.length).toBeGreaterThanOrEqual(2);
      expect(
        requests.every(
          (request) => request.authorization === `Bearer ${token}`,
        ),
      ).toBe(true);
      expect(fake.calls.some((call) => call.startsWith("remove:"))).toBe(false);
    } finally {
      registry.dispose();
    }
  });
});
