// @vitest-environment happy-dom
import { RegistryContext } from "@effect/atom-react";
import {
  makeConnectorStorage,
  type ConnectorKeyValueStorage,
} from "@opencode-bazook/client-runtime";
import type {
  DeploymentSnapshot,
  DeploymentSummary,
} from "@opencode-bazook/contracts";
import { Redacted } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createConnectorAtoms } from "#/lib/connector.ts";
import { DeploymentListScreen } from "./DeploymentListScreen.tsx";
import type { DeploymentListTimers } from "./deployment-list.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
}));

const token = "A".repeat(43);
const pollIntervalMs = 20;

const summary = (
  id: string,
  createdAt: string,
  overrides: Partial<DeploymentSummary> = {},
): DeploymentSummary => ({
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
  ...overrides,
});

const snapshot = (
  current: DeploymentSummary,
  overrides: Partial<DeploymentSnapshot> = {},
): DeploymentSnapshot => ({
  id: current.id,
  stackId: current.stackId,
  status: current.status,
  phase: current.phase,
  createdAt: current.createdAt,
  startedAt: current.startedAt,
  finishedAt: current.finishedAt,
  lastSeq: current.lastSeq,
  truncated: current.truncated,
  deletion: current.deletion,
  events: [],
  passwordReveal: { available: false, reason: "not_succeeded" },
  ...overrides,
});

const withDeletion = (
  base: DeploymentSummary,
  deletion: DeploymentSummary["deletion"],
): DeploymentSummary => ({
  id: base.id,
  stackId: base.stackId,
  status: base.status,
  phase: base.phase,
  createdAt: base.createdAt,
  startedAt: base.startedAt,
  finishedAt: base.finishedAt,
  lastSeq: base.lastSeq,
  truncated: base.truncated,
  deletion,
});

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const makeFakeStorage = (): ConnectorKeyValueStorage => {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
};

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly authorization: string | null;
}

const createManualTimers = () => {
  const active = new Set<{
    readonly callback: () => void;
    readonly intervalMs: number;
  }>();
  const timers: DeploymentListTimers = {
    setInterval: (callback, intervalMs) => {
      const entry = { callback, intervalMs };
      active.add(entry);
      return () => {
        active.delete(entry);
      };
    },
  };
  return {
    timers,
    activeCount: () => active.size,
    intervals: () => [...active].map((entry) => entry.intervalMs),
    tick: () => {
      for (const entry of [...active]) {
        entry.callback();
      }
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

const createHarness = (
  handler: (request: RecordedRequest) => Response | Promise<Response>,
) => {
  const storage = makeFakeStorage();
  makeConnectorStorage(storage).save({
    token: Redacted.make(token),
    port: 48456,
  });
  const requests: RecordedRequest[] = [];
  let pending = 0;
  const hasPendingRequests = () => pending > 0;
  const idleWaiters: Array<() => void> = [];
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
    pending += 1;
    try {
      return await handler(request);
    } finally {
      pending -= 1;
      if (pending === 0) {
        for (const resolve of idleWaiters.splice(0)) {
          resolve();
        }
      }
    }
  };
  const settle = async () => {
    while (true) {
      await flush();
      if (!hasPendingRequests()) {
        await flush();
        if (!hasPendingRequests()) {
          return;
        }
        continue;
      }
      await new Promise<void>((resolve) => idleWaiters.push(resolve));
    }
  };
  const atoms = createConnectorAtoms({
    sessionStorage: storage,
    fetch: fetchImpl,
  });
  const registry = AtomRegistry.make();
  const manualTimers = createManualTimers();
  return {
    atoms,
    registry,
    requests,
    settle,
    timers: manualTimers.timers,
    activeTimers: manualTimers.activeCount,
    timerIntervals: manualTimers.intervals,
    tick: manualTimers.tick,
  };
};

const renderedCleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (renderedCleanups.length > 0) {
    const cleanup = renderedCleanups.pop();
    await cleanup?.();
  }
  mocks.navigate.mockReset();
  vi.restoreAllMocks();
});

beforeEach(() => {
  mocks.navigate.mockReset();
});

const renderScreen = async (
  harness: ReturnType<typeof createHarness>,
): Promise<{
  readonly container: HTMLElement;
  readonly unmount: () => Promise<void>;
}> => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(
        RegistryContext.Provider,
        { value: harness.registry },
        createElement(DeploymentListScreen, {
          atom: harness.atoms.listDeploymentsAtom,
          deleteAtom: harness.atoms.deleteDeploymentAtom,
          pollIntervalMs,
          timers: harness.timers,
        }),
      ),
    );
  });
  await harness.settle();
  let unmounted = false;
  const unmount = async () => {
    if (unmounted) return;
    unmounted = true;
    await act(async () => {
      root.unmount();
    });
    container.remove();
  };
  renderedCleanups.push(unmount);
  return { container, unmount };
};

const actionButton = (
  container: ParentNode,
  deploymentId: string,
): HTMLButtonElement => {
  const button = container.querySelector(
    `button[aria-label="Actions for deployment ${deploymentId}"]`,
  );
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error("Action button not found: " + deploymentId);
  }
  return button;
};

const menuItems = (): HTMLElement[] =>
  [...document.body.querySelectorAll('[role="menuitem"]')].filter(
    (element): element is HTMLElement => element instanceof HTMLElement,
  );

const deleteMenuItem = (): HTMLElement => {
  const item = menuItems().find((candidate) =>
    candidate.textContent.includes("Delete"),
  );
  if (item === undefined) {
    throw new Error("Delete menu item not found");
  }
  return item;
};

const openDeleteMenu = async (
  container: ParentNode,
  deploymentId: string,
): Promise<HTMLElement> => {
  await act(async () => {
    actionButton(container, deploymentId).dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0 }),
    );
  });
  await flush();
  return deleteMenuItem();
};

const dialog = (): HTMLElement | null =>
  document.body.querySelector('[data-slot="alert-dialog-content"]');

const dialogInput = (): HTMLInputElement => {
  const input = document.body.querySelector(
    '[data-slot="alert-dialog-content"] input',
  );
  if (!(input instanceof HTMLInputElement)) {
    throw new Error("Dialog input not found");
  }
  return input;
};

const typeInto = async (input: HTMLInputElement, value: string) => {
  const descriptor = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  );
  // oxlint-disable-next-line typescript/unbound-method
  const setter = descriptor?.set;
  if (setter === undefined) {
    throw new Error("No native input value setter");
  }
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const dialogButton = (label: string): HTMLButtonElement => {
  const candidates = [...(dialog()?.querySelectorAll("button") ?? [])].filter(
    (candidate): candidate is HTMLButtonElement =>
      candidate instanceof HTMLButtonElement,
  );
  const match = candidates.find(
    (candidate) => candidate.textContent.trim() === label,
  );
  if (match === undefined) {
    throw new Error(
      "Dialog button not found: " +
        label +
        " (found " +
        candidates.map((c) => c.textContent.trim()).join(", ") +
        ")",
    );
  }
  return match;
};

const openDeleteDialog = async (
  container: ParentNode,
  deploymentId: string,
) => {
  const item = await openDeleteMenu(container, deploymentId);
  await act(async () => {
    item.click();
  });
  await flush();
  expect(dialog()).not.toBeNull();
};

const confirmDelete = async (
  container: ParentNode,
  deploymentId: string,
  harness: ReturnType<typeof createHarness>,
) => {
  await openDeleteDialog(container, deploymentId);
  expect(dialog()?.textContent).toContain("Delete deployment?");
  expect(dialog()?.textContent).toContain("backup bucket");
  expect(dialog()?.textContent).toContain("EBS snapshots");
  expect(dialog()?.textContent).toContain("Secrets parameter");
  const deleteButton = dialogButton("Delete");
  expect(deleteButton.disabled).toBe(true);
  await typeInto(dialogInput(), "confirm");
  expect(dialogButton("Delete").disabled).toBe(false);
  await act(async () => {
    dialogButton("Delete").click();
  });
  await harness.settle();
};

describe("deployment list deletion interactions", () => {
  it("opens the Delete action only for deletable terminal deployments", async () => {
    const running = summary(
      "11111111-1111-1111-1111-111111111111",
      "2026-01-01T00:00:00.000Z",
      { status: "running", phase: "deploying" },
    );
    const deletable = summary(
      "22222222-2222-2222-2222-222222222222",
      "2026-02-01T00:00:00.000Z",
    );
    const deleting = summary(
      "33333333-3333-3333-3333-333333333333",
      "2026-03-01T00:00:00.000Z",
      {
        deletion: {
          state: "deleting",
          startedAt: "2026-03-01T00:01:00.000Z",
          finishedAt: null,
        },
      },
    );
    const failedDeletion = summary(
      "44444444-4444-4444-4444-444444444444",
      "2026-04-01T00:00:00.000Z",
      {
        deletion: {
          state: "failed",
          startedAt: "2026-04-01T00:01:00.000Z",
          finishedAt: "2026-04-01T00:02:00.000Z",
          error: { message: "Stack deletion failed: denied", kind: "delete" },
        },
      },
    );
    const harness = createHarness(() =>
      jsonResponse([running, deletable, deleting, failedDeletion]),
    );
    try {
      const { container, unmount } = await renderScreen(harness);
      expect(container.textContent).toContain(deletable.id);

      const runningItem = await openDeleteMenu(container, running.id);
      expect(
        runningItem.getAttribute("aria-disabled") === "true" ||
          runningItem.hasAttribute("disabled") ||
          runningItem.hasAttribute("data-disabled"),
      ).toBe(true);

      const deletingItem = await openDeleteMenu(container, deleting.id);
      expect(
        deletingItem.getAttribute("aria-disabled") === "true" ||
          deletingItem.hasAttribute("disabled") ||
          deletingItem.hasAttribute("data-disabled"),
      ).toBe(true);

      const retryItem = await openDeleteMenu(container, failedDeletion.id);
      expect(retryItem.getAttribute("aria-disabled")).not.toBe("true");
      expect(retryItem.hasAttribute("data-disabled")).toBe(false);

      const deletableItem = await openDeleteMenu(container, deletable.id);
      expect(deletableItem.getAttribute("aria-disabled")).not.toBe("true");
      expect(deletableItem.hasAttribute("data-disabled")).toBe(false);
      await unmount();
    } finally {
      harness.registry.dispose();
    }
  });

  it("requires the typed confirm phrase and never requests deletion when cancelled", async () => {
    const target = summary(
      "55555555-5555-5555-5555-555555555555",
      "2026-05-01T00:00:00.000Z",
    );
    let deletes = 0;
    const harness = createHarness((request) => {
      if (request.method === "DELETE") {
        deletes += 1;
        return jsonResponse(snapshot(target), 202);
      }
      return jsonResponse([target]);
    });
    try {
      const { container, unmount } = await renderScreen(harness);
      expect(container.textContent).toContain(target.id);

      await openDeleteDialog(container, target.id);
      await typeInto(dialogInput(), "wrong");
      expect(dialogButton("Delete").disabled).toBe(true);
      await act(async () => {
        dialogButton("Cancel").click();
      });
      await flush();
      expect(dialog()).toBeNull();
      expect(deletes).toBe(0);

      await openDeleteDialog(container, target.id);
      await typeInto(dialogInput(), "confirm");
      expect(dialogButton("Delete").disabled).toBe(false);
      await act(async () => {
        dialogInput().dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
      });
      await flush();
      expect(dialog()).toBeNull();
      expect(deletes).toBe(0);
      await unmount();
    } finally {
      harness.registry.dispose();
    }
  });

  it("shows live Deleting state, keeps other rows usable, polls, and removes the row on success", async () => {
    const target = summary(
      "66666666-6666-6666-6666-666666666666",
      "2026-06-01T00:00:00.000Z",
    );
    const other = summary(
      "77777777-7777-7777-7777-777777777777",
      "2026-07-01T00:00:00.000Z",
    );
    const deletingTarget = withDeletion(target, {
      state: "deleting",
      startedAt: "2026-06-01T00:01:00.000Z",
      finishedAt: null,
    });
    let rows: DeploymentSummary[] = [target, other];
    const harness = createHarness((request) => {
      if (request.method === "DELETE") {
        rows = [deletingTarget, other];
        return jsonResponse(snapshot(deletingTarget), 202);
      }
      return jsonResponse(rows);
    });
    try {
      const { container, unmount } = await renderScreen(harness);
      expect(container.textContent).toContain(target.id);

      await confirmDelete(container, target.id, harness);
      expect(container.textContent).toContain("Deleting");
      expect(container.textContent).toContain(target.id);
      expect(
        container.querySelector('[aria-label="Deleting deployment"]'),
      ).not.toBeNull();
      expect(harness.activeTimers()).toBe(1);
      expect(harness.timerIntervals()).toEqual([pollIntervalMs]);
      expect(
        harness.requests.filter((request) => request.method === "DELETE"),
      ).toHaveLength(1);
      const deleteRequest = harness.requests.find(
        (request) => request.method === "DELETE",
      );
      expect(deleteRequest?.url).toBe(
        "http://127.0.0.1:48456/deployments/" + target.id,
      );
      expect(deleteRequest?.authorization).toBe("Bearer " + token);

      const otherLink = container.querySelector(
        'a[href="/deployments/' + other.id + '"]',
      );
      if (!(otherLink instanceof HTMLAnchorElement)) {
        throw new Error("Other deployment link not found");
      }
      await act(async () => {
        otherLink.click();
      });
      expect(mocks.navigate).toHaveBeenCalledWith({
        to: "/deployments/$id",
        params: { id: other.id },
      });

      rows = [other];
      harness.tick();
      await harness.settle();
      expect(container.textContent).not.toContain(target.id);
      expect(container.textContent).toContain(other.id);
      expect(dialog()).toBeNull();
      expect(harness.activeTimers()).toBe(0);
      const requestsAfterRemoval = harness.requests.length;
      harness.tick();
      await harness.settle();
      expect(harness.requests.length).toBe(requestsAfterRemoval);
      await unmount();
    } finally {
      harness.registry.dispose();
    }
  });

  it("keeps a failed deletion row with its error and retries deletion", async () => {
    const target = summary(
      "88888888-8888-8888-8888-888888888888",
      "2026-08-01T00:00:00.000Z",
    );
    const deletingTarget = withDeletion(target, {
      state: "deleting",
      startedAt: "2026-08-01T00:01:00.000Z",
      finishedAt: null,
    });
    const failedTarget = withDeletion(target, {
      state: "failed",
      startedAt: "2026-08-01T00:01:00.000Z",
      finishedAt: "2026-08-01T00:02:00.000Z",
      error: { message: "Stack deletion failed: denied", kind: "delete" },
    });
    const retryingTarget = withDeletion(target, {
      state: "deleting",
      startedAt: "2026-08-01T00:03:00.000Z",
      finishedAt: null,
    });
    let rows: DeploymentSummary[] = [target];
    let deletionCount = 0;
    const harness = createHarness((request) => {
      if (request.method === "DELETE") {
        deletionCount += 1;
        rows = [deletionCount === 1 ? deletingTarget : retryingTarget];
        return jsonResponse(
          snapshot(deletionCount === 1 ? deletingTarget : retryingTarget),
          202,
        );
      }
      return jsonResponse(rows);
    });
    try {
      const { container, unmount } = await renderScreen(harness);
      expect(container.textContent).toContain(target.id);
      await confirmDelete(container, target.id, harness);
      expect(container.textContent).toContain("Deleting");
      expect(harness.activeTimers()).toBe(1);

      rows = [failedTarget];
      harness.tick();
      await harness.settle();
      expect(container.textContent).toContain("Deletion failed");
      expect(container.textContent).toContain("Stack deletion failed: denied");
      expect(container.textContent).toContain(target.id);
      expect(harness.activeTimers()).toBe(0);

      const requestsAfterFailure = harness.requests.length;
      harness.tick();
      await harness.settle();
      expect(harness.requests.length).toBe(requestsAfterFailure);

      const retryItem = await openDeleteMenu(container, target.id);
      expect(retryItem.getAttribute("aria-disabled")).not.toBe("true");
      await act(async () => {
        retryItem.click();
      });
      await flush();
      expect(dialog()).not.toBeNull();
      await typeInto(dialogInput(), "confirm");
      await act(async () => {
        dialogButton("Delete").click();
      });
      await harness.settle();
      expect(
        harness.requests.filter((request) => request.method === "DELETE"),
      ).toHaveLength(2);
      expect(container.textContent).toContain("Deleting");
      expect(harness.activeTimers()).toBe(1);

      rows = [];
      harness.tick();
      await harness.settle();
      expect(container.textContent).not.toContain(target.id);
      expect(harness.activeTimers()).toBe(0);
      await unmount();
    } finally {
      harness.registry.dispose();
    }
  });

  it("keeps the deletion dialog open with the conflict message when deletion cannot start", async () => {
    const target = summary(
      "99999999-9999-9999-9999-999999999999",
      "2026-09-01T00:00:00.000Z",
    );
    const harness = createHarness((request) => {
      if (request.method === "DELETE") {
        return jsonResponse(
          {
            _tag: "ConnectorConflict",
            message:
              "Another deployment or deletion is active. Wait for it to finish, then retry deletion.",
            kind: "active_operation",
          },
          409,
        );
      }
      return jsonResponse([target]);
    });
    try {
      const { container, unmount } = await renderScreen(harness);
      expect(container.textContent).toContain(target.id);
      await confirmDelete(container, target.id, harness);

      expect(document.body.textContent).toContain(
        "Another deployment or deletion is active. Wait for it to finish, then retry deletion.",
      );
      expect(dialog()).not.toBeNull();
      expect(container.textContent).toContain(target.id);
      expect(dialogInput().value).toBe("confirm");
      await unmount();
    } finally {
      harness.registry.dispose();
    }
  });

  it("uses the conflict kind fallback when deletion status returns an empty message", async () => {
    const target = summary(
      "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
      "2026-11-01T00:00:00.000Z",
    );
    const harness = createHarness((request) => {
      if (request.method === "DELETE") {
        return jsonResponse(
          {
            _tag: "ConnectorConflict",
            message: "",
            kind: "deletion_in_progress",
          },
          409,
        );
      }
      return jsonResponse([target]);
    });
    try {
      const { container, unmount } = await renderScreen(harness);
      expect(container.textContent).toContain(target.id);
      await confirmDelete(container, target.id, harness);

      expect(document.body.textContent).toContain(
        "Deletion is already in progress.",
      );
      expect(dialog()).not.toBeNull();
      expect(container.textContent).toContain(target.id);
      expect(dialogInput().value).toBe("confirm");
      expect(document.body.textContent).not.toContain(
        "Connector reported a conflict",
      );
      await unmount();
    } finally {
      harness.registry.dispose();
    }
  });

  it("preserves deleting state and polling across navigating away and back", async () => {
    const deletingTarget = summary(
      "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      "2026-10-01T00:00:00.000Z",
      {
        deletion: {
          state: "deleting",
          startedAt: "2026-10-01T00:01:00.000Z",
          finishedAt: null,
        },
      },
    );
    const harness = createHarness(() => jsonResponse([deletingTarget]));
    try {
      const first = await renderScreen(harness);
      expect(first.container.textContent).toContain("Deleting");
      expect(harness.activeTimers()).toBe(1);
      const requestsBeforeUnmount = harness.requests.length;
      await first.unmount();
      expect(harness.activeTimers()).toBe(0);
      harness.tick();
      await harness.settle();
      expect(harness.requests.length).toBe(requestsBeforeUnmount);

      const second = await renderScreen(harness);
      expect(second.container.textContent).toContain("Deleting");
      expect(harness.activeTimers()).toBe(1);
      const requestsOnRemount = harness.requests.length;
      harness.tick();
      await harness.settle();
      expect(harness.requests.length).toBe(requestsOnRemount + 1);
      expect(
        harness.requests.every(
          (request) => request.authorization === "Bearer " + token,
        ),
      ).toBe(true);
      await second.unmount();
    } finally {
      harness.registry.dispose();
    }
  });
});
