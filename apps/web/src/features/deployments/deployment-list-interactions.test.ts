// @vitest-environment happy-dom
import { RegistryContext } from "@effect/atom-react";
import {
  makeConnectorStorage,
  type ConnectorKeyValueStorage,
} from "@opencode-bazook/client-runtime/connector/storage";
import type { DeploymentSummary } from "@opencode-bazook/contracts";
import { Redacted } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createConnectorAtoms } from "#/lib/connector.ts";
import { DeploymentListView } from "./DeploymentListView.tsx";
import { useDeploymentList } from "./hooks/use-deployment-list.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const token = "A".repeat(43);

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

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const deferred = <A>() => {
  let resolve: (value: A) => void = () => {};
  const promise = new Promise<A>((settleResolve) => {
    resolve = settleResolve;
  });
  return { promise, resolve };
};

const makeFakeStorage = () => {
  const data = new Map<string, string>();
  const calls: string[] = [];
  const storage: ConnectorKeyValueStorage = {
    getItem: (key) => {
      calls.push("get:" + key);
      return data.get(key) ?? null;
    },
    setItem: (key, value) => {
      calls.push("set:" + key);
      data.set(key, value);
    },
    removeItem: (key) => {
      calls.push("remove:" + key);
      data.delete(key);
    },
  };
  return { storage, data, calls };
};

type ConnectorAtoms = ReturnType<typeof createConnectorAtoms>;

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

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly authorization: string | null;
}

const createListHarness = (
  handler: (request: RecordedRequest) => Response | Promise<Response>,
) => {
  const fake = makeFakeStorage();
  makeConnectorStorage(fake.storage).save({
    token: Redacted.make(token),
    port: 48456,
  });
  fake.calls.length = 0;
  const requests: RecordedRequest[] = [];
  const fetchImpl: typeof globalThis.fetch = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const request: RecordedRequest = {
      method: init?.method ?? "GET",
      url,
      authorization: new Headers(init?.headers).get("authorization"),
    };
    requests.push(request);
    return handler(request);
  };
  const atoms = createConnectorAtoms({
    sessionStorage: fake.storage,
    fetch: fetchImpl,
  });
  const registry = AtomRegistry.make();
  return { atoms, registry, fake, requests };
};

const render = async (
  element: ReactNode,
): Promise<{
  readonly container: HTMLElement;
  readonly unmount: () => Promise<void>;
}> => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
  });
  let unmounted = false;
  return {
    container,
    unmount: async () => {
      if (unmounted) {
        return;
      }
      unmounted = true;
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
};

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

const waitForText = async (
  container: HTMLElement,
  text: string,
): Promise<void> => {
  const deadline = Date.now() + 1_000;
  while (!container.textContent.includes(text) && Date.now() < deadline) {
    await flush();
  }
  expect(container.textContent).toContain(text);
};

const findButton = (
  container: HTMLElement,
  label: string,
): HTMLButtonElement => {
  const button = [...container.querySelectorAll("button")].find((candidate) =>
    candidate.textContent.includes(label),
  );
  if (button === undefined) {
    throw new Error("Button not found: " + label);
  }
  return button;
};

const renderedCleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (renderedCleanups.length > 0) {
    const cleanup = renderedCleanups.pop();
    await cleanup?.();
  }
  vi.restoreAllMocks();
});

const renderTracked = async (element: ReactNode) => {
  const rendered = await render(element);
  renderedCleanups.push(rendered.unmount);
  return rendered;
};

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
    const { atoms, registry, requests } = createListHarness(
      () => pending.promise,
    );
    const onCreate = vi.fn();
    const onOpenDeployment = vi.fn();
    try {
      const { container } = await renderTracked(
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
        findButton(container, "New deployment").click();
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
    const { atoms, registry, requests } = createListHarness(() => {
      calls += 1;
      if (calls === 1) {
        return new Response("boom", { status: 500 });
      }
      return jsonResponse([recovered]);
    });
    try {
      const { container } = await renderTracked(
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
      await waitForText(container, "Could not load deployments");
      expect(requests).toHaveLength(1);

      await act(async () => {
        findButton(container, "Retry").click();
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
    const { atoms, registry, fake, requests } = createListHarness(() => {
      calls += 1;
      return jsonResponse(calls === 1 ? [first] : [second]);
    });
    try {
      const firstRender = await render(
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

      const secondRender = await renderTracked(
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
