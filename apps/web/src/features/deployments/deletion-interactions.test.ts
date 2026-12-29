// @vitest-environment happy-dom
import { ConnectorConflict } from "@opencode-bazook/client-runtime/connector/failure";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  alertDialog,
  alertDialogButton,
  alertDialogInput,
  queryAlertDialog,
} from "../../../test/alert-dialog.ts";
import { findButtonByText, typeInto } from "../../../test/dom.ts";
import { act, flush, render } from "../../../test/render.ts";
import { DeploymentProgressScreen } from "./DeploymentProgressScreen.tsx";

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

beforeEach(() => {
  mocks.navigate.mockReset();
  mocks.refresh.mockReset();
  mocks.deleteDeployment.mockClear();
  mocks.deleteDeployment.mockResolvedValue(mocks.snapshot);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const openDialogAndConfirm = async (container: HTMLElement) => {
  await act(async () => {
    findButtonByText(container, "Delete deployment").click();
  });
  const dialog = alertDialog();
  expect(dialog.textContent).toContain("Delete deployment?");
  expect(dialog.textContent).toContain("CloudFormation stack deletion");
  expect(dialog.textContent).toContain("backup bucket");
  expect(dialog.textContent).toContain("backups");
  expect(dialog.textContent).toContain("EBS snapshots");
  expect(dialog.textContent).toContain("Secrets parameter");

  const confirmButton = alertDialogButton("Delete");
  expect(confirmButton.disabled).toBe(true);
  await typeInto(alertDialogInput(), "  confirm  ");
  expect(alertDialogButton("Delete").disabled).toBe(false);
  await act(async () => {
    alertDialogButton("Delete").click();
  });
  await flush();
};

describe("deployment deletion details interactions", () => {
  it("confirms with trimmed lowercase text, deletes, refreshes the list, and navigates to /", async () => {
    await using screen = await render(
      createElement(DeploymentProgressScreen, { id: "dep-1" }),
    );
    await openDialogAndConfirm(screen.container);

    expect(mocks.deleteDeployment).toHaveBeenCalledWith("dep-1");
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });
    expect(queryAlertDialog()).toBeNull();
  });

  it("keeps the dialog open with an error and does not navigate on failure", async () => {
    mocks.deleteDeployment.mockRejectedValueOnce(
      new ConnectorConflict({
        message:
          "Another deployment or deletion is active. Wait for it to finish, then retry deletion.",
        kind: "active_operation",
      }),
    );
    await using screen = await render(
      createElement(DeploymentProgressScreen, { id: "dep-1" }),
    );
    await openDialogAndConfirm(screen.container);

    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(queryAlertDialog()).not.toBeNull();
    expect(alertDialog().textContent).toContain(
      "Another deployment or deletion is active. Wait for it to finish, then retry deletion.",
    );
    expect(alertDialogInput().value).toBe("  confirm  ");
  });
});
