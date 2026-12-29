// @vitest-environment happy-dom
import { ConnectorConflict } from "@opencode-bazook/client-runtime/connector/failure";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeploymentProgressScreen } from "./DeploymentProgressScreen.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const mocks = vi.hoisted(() => {
  const snapshot = {
    id: "dep-1",
    stackId: "OpenCodeBazook-dep-1",
    status: "succeeded",
    phase: "finalizing",
    createdAt: "2026-01-01T00:00:00.000Z",
    startedAt: "2026-01-01T00:00:01.000Z",
    finishedAt: "2026-01-01T00:00:02.000Z",
    lastSeq: 1,
    truncated: false,
    events: [
      {
        seq: 1,
        timestamp: "2026-01-01T00:00:02.000Z",
        level: "info",
        message: "Deployment succeeded",
      },
    ],
    passwordReveal: { available: false, reason: "not_succeeded" },
    deletion: {
      state: "none",
      startedAt: null,
      finishedAt: null,
    },
  };
  return {
    navigate: vi.fn(),
    refresh: vi.fn(),
    retry: vi.fn(),
    deleteDeployment: vi.fn(async (_id: string) => snapshot),
    reveal: vi.fn(async (_id: string) => ({ password: "unused" })),
    snapshot,
  };
});

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
}));

vi.mock("@effect/atom-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@effect/atom-react")>();
  return {
    ...actual,
    useAtomRefresh: () => mocks.refresh,
  };
});

vi.mock("#/lib/connector.ts", () => ({
  listDeploymentsAtom: { label: "listDeployments" },
}));

vi.mock("./hooks/use-deployment-progress.ts", () => ({
  useDeploymentProgress: () => ({
    progress: {
      snapshot: mocks.snapshot,
      loading: false,
      polling: false,
      requestError: undefined,
    },
    retry: mocks.retry,
  }),
}));

vi.mock("./hooks/use-reveal-deployment-password.ts", () => ({
  useRevealDeploymentPassword: () => mocks.reveal,
}));

vi.mock("./hooks/use-delete-deployment.ts", () => ({
  useDeleteDeployment: () => mocks.deleteDeployment,
}));

const renderedCleanups: Array<() => Promise<void>> = [];

beforeEach(() => {
  mocks.navigate.mockReset();
  mocks.refresh.mockReset();
  mocks.deleteDeployment.mockClear();
  mocks.deleteDeployment.mockResolvedValue(mocks.snapshot);
});

afterEach(async () => {
  while (renderedCleanups.length > 0) {
    const cleanup = renderedCleanups.pop();
    await cleanup?.();
  }
  vi.restoreAllMocks();
});

const renderScreen = async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(DeploymentProgressScreen, { id: "dep-1" }));
  });
  renderedCleanups.push(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
  return container;
};

const buttonByText = (
  root: ParentNode,
  label: string,
  exact = false,
): HTMLButtonElement => {
  const button = [...root.querySelectorAll("button")].find((candidate) =>
    exact
      ? candidate.textContent.trim() === label
      : candidate.textContent.includes(label),
  );
  if (button === undefined) {
    throw new Error("Button not found: " + label);
  }
  return button;
};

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

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

const openDialogAndConfirm = async (container: HTMLElement) => {
  await act(async () => {
    buttonByText(container, "Delete deployment").click();
  });
  expect(document.body.textContent).toContain("Delete deployment?");
  expect(document.body.textContent).toContain("CloudFormation stack deletion");
  expect(document.body.textContent).toContain("backup bucket");
  expect(document.body.textContent).toContain("backups");
  expect(document.body.textContent).toContain("EBS snapshots");
  expect(document.body.textContent).toContain("Secrets parameter");

  const confirmButton = buttonByText(document.body, "Delete", true);
  expect(confirmButton.disabled).toBe(true);
  await typeInto(dialogInput(), "  confirm  ");
  expect(buttonByText(document.body, "Delete", true).disabled).toBe(false);
  await act(async () => {
    buttonByText(document.body, "Delete", true).click();
  });
  await flush();
};

describe("deployment deletion details interactions", () => {
  it("confirms with trimmed lowercase text, deletes, refreshes the list, and navigates to /", async () => {
    const container = await renderScreen();
    await openDialogAndConfirm(container);

    expect(mocks.deleteDeployment).toHaveBeenCalledWith("dep-1");
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });
    expect(
      document.body.querySelector('[data-slot="alert-dialog-content"]'),
    ).toBeNull();
  });

  it("keeps the dialog open with an error and does not navigate on failure", async () => {
    mocks.deleteDeployment.mockRejectedValueOnce(
      new ConnectorConflict({
        message:
          "Another deployment or deletion is active. Wait for it to finish, then retry deletion.",
        kind: "active_operation",
      }),
    );
    const container = await renderScreen();
    await openDialogAndConfirm(container);

    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(
      document.body.querySelector('[data-slot="alert-dialog-content"]'),
    ).not.toBeNull();
    expect(document.body.textContent).toContain(
      "Another deployment or deletion is active. Wait for it to finish, then retry deletion.",
    );
    expect(dialogInput().value).toBe("  confirm  ");
  });
});
