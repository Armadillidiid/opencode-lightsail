// @vitest-environment happy-dom
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findButtonByText } from "../../../test/dom.ts";
import { act, render } from "../../../test/render.ts";
import { DeploymentProgressView } from "./DeploymentProgressView.tsx";
import { initialDeploymentProgressState } from "./deployment-progress.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("deployment details navigation actions", () => {
  it("invokes back-to-list and new-deployment callbacks", async () => {
    const onBackToList = vi.fn();
    const onNewDeployment = vi.fn();
    await using screen = await render(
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
      findButtonByText(screen.container, "Back to list").click();
    });
    expect(onBackToList).toHaveBeenCalledTimes(1);

    await act(async () => {
      findButtonByText(screen.container, "New deployment").click();
    });
    expect(onNewDeployment).toHaveBeenCalledTimes(1);
  });
});
