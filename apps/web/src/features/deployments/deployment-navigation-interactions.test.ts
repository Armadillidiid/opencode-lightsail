// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DeploymentProgressView } from "./DeploymentProgressView.tsx";
import { initialDeploymentProgressState } from "./deployment-progress.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const renderedCleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (renderedCleanups.length > 0) {
    const cleanup = renderedCleanups.pop();
    await cleanup?.();
  }
  vi.restoreAllMocks();
});

const renderTracked = async (element: ReactElement) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
  });
  renderedCleanups.push(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
  return container;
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

describe("deployment details navigation actions", () => {
  it("invokes back-to-list and new-deployment callbacks", async () => {
    const onBackToList = vi.fn();
    const onNewDeployment = vi.fn();
    const container = await renderTracked(
      createElement(DeploymentProgressView, {
        id: "dep-1",
        progress: initialDeploymentProgressState,
        onRetry: () => {},
        onBackToList,
        onNewDeployment,
        onRevealPassword: async () => ({ password: "unused" }),
        onDelete: () => {},
      }),
    );

    await act(async () => {
      findButton(container, "Back to list").click();
    });
    expect(onBackToList).toHaveBeenCalledTimes(1);

    await act(async () => {
      findButton(container, "New deployment").click();
    });
    expect(onNewDeployment).toHaveBeenCalledTimes(1);
  });
});
