import { RegistryContext } from "@effect/atom-react";
import type {
  DeploymentSnapshot,
  DeploymentSummary,
} from "@opencode-bazook/contracts";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  alertDialog,
  alertDialogButton,
  alertDialogInput,
  queryAlertDialog,
} from "../../../test/alert-dialog.ts";
import {
  createConnectorTestHarness,
  jsonResponse,
  testConnectorToken as token,
  type ConnectorFetchHandler,
} from "../../../test/connector-harness.ts";
import { typeInto } from "../../../test/dom.ts";
import { act, flush, render } from "../../../test/render.ts";
import { DeploymentListScreen } from "./DeploymentListScreen.tsx";
import type { DeploymentListTimers } from "./deployment-list.ts";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
}));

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

const createHarness = (handler: ConnectorFetchHandler) => {
  let pending = 0;
  const idleWaiters: Array<() => void> = [];
  const trackedHandler: ConnectorFetchHandler = async (request) => {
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
  const hasPendingRequests = () => pending > 0;
  const base = createConnectorTestHarness(trackedHandler);
  const manualTimers = createManualTimers();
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
  return {
    ...base,
    settle,
    timers: manualTimers.timers,
    activeTimers: manualTimers.activeCount,
    timerIntervals: manualTimers.intervals,
    tick: manualTimers.tick,
  };
};

type DeletionHarness = ReturnType<typeof createHarness>;

afterEach(() => {
  mocks.navigate.mockReset();
  vi.restoreAllMocks();
});

beforeEach(() => {
  mocks.navigate.mockReset();
});

const renderScreen = async (harness: DeletionHarness) => {
  const screen = await render(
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
  await harness.settle();
  return screen;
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

const openDeleteDialog = async (
  container: ParentNode,
  deploymentId: string,
) => {
  const item = await openDeleteMenu(container, deploymentId);
  await act(async () => {
    item.click();
  });
  await flush();
  expect(queryAlertDialog()).not.toBeNull();
};

const confirmDelete = async (
  container: ParentNode,
  deploymentId: string,
  harness: DeletionHarness,
) => {
  await openDeleteDialog(container, deploymentId);
  const dialog = alertDialog();
  expect(dialog.textContent).toContain("Delete deployment?");
  expect(dialog.textContent).toContain("backup bucket");
  expect(dialog.textContent).toContain("EBS snapshots");
  expect(dialog.textContent).toContain("Secrets parameter");
  const deleteButton = alertDialogButton("Delete");
  expect(deleteButton.disabled).toBe(true);
  await typeInto(alertDialogInput(), "confirm");
  expect(alertDialogButton("Delete").disabled).toBe(false);
  await act(async () => {
    alertDialogButton("Delete").click();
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
      await using screen = await renderScreen(harness);
      const { container, unmount } = screen;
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
      await using screen = await renderScreen(harness);
      const { container, unmount } = screen;
      expect(container.textContent).toContain(target.id);

      await openDeleteDialog(container, target.id);
      await typeInto(alertDialogInput(), "wrong");
      expect(alertDialogButton("Delete").disabled).toBe(true);
      await act(async () => {
        alertDialogButton("Cancel").click();
      });
      await flush();
      expect(queryAlertDialog()).toBeNull();
      expect(deletes).toBe(0);

      await openDeleteDialog(container, target.id);
      await typeInto(alertDialogInput(), "confirm");
      expect(alertDialogButton("Delete").disabled).toBe(false);
      await act(async () => {
        alertDialogInput().dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
      });
      await flush();
      expect(queryAlertDialog()).toBeNull();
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
      await using screen = await renderScreen(harness);
      const { container, unmount } = screen;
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
      expect(queryAlertDialog()).toBeNull();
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
      await using screen = await renderScreen(harness);
      const { container, unmount } = screen;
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
      expect(queryAlertDialog()).not.toBeNull();
      await typeInto(alertDialogInput(), "confirm");
      await act(async () => {
        alertDialogButton("Delete").click();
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
      await using screen = await renderScreen(harness);
      const { container, unmount } = screen;
      expect(container.textContent).toContain(target.id);
      await confirmDelete(container, target.id, harness);

      expect(document.body.textContent).toContain(
        "Another deployment or deletion is active. Wait for it to finish, then retry deletion.",
      );
      expect(queryAlertDialog()).not.toBeNull();
      expect(container.textContent).toContain(target.id);
      expect(alertDialogInput().value).toBe("confirm");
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
      await using screen = await renderScreen(harness);
      const { container, unmount } = screen;
      expect(container.textContent).toContain(target.id);
      await confirmDelete(container, target.id, harness);

      expect(document.body.textContent).toContain(
        "Deletion is already in progress.",
      );
      expect(queryAlertDialog()).not.toBeNull();
      expect(container.textContent).toContain(target.id);
      expect(alertDialogInput().value).toBe("confirm");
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
      await using first = await renderScreen(harness);
      expect(first.container.textContent).toContain("Deleting");
      expect(harness.activeTimers()).toBe(1);
      const requestsBeforeUnmount = harness.requests.length;
      await first.unmount();
      expect(harness.activeTimers()).toBe(0);
      harness.tick();
      await harness.settle();
      expect(harness.requests.length).toBe(requestsBeforeUnmount);

      await using second = await renderScreen(harness);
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
