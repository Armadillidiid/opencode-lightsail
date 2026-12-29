// @vitest-environment happy-dom
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  alertDialogButton,
  alertDialogInput,
} from "../../test/alert-dialog.ts";
import { typeInto } from "../../test/dom.ts";
import { act, flush, render } from "../../test/render.ts";
import {
  TypedConfirmDialog,
  isConfirmPhraseValid,
} from "./typed-confirm-dialog.tsx";

afterEach(() => {
  vi.restoreAllMocks();
});

const renderDialog = async (
  props: Partial<Parameters<typeof TypedConfirmDialog>[0]> = {},
) => {
  const onOpenChange = vi.fn();
  const onConfirm = vi.fn(async () => {});
  const screen = await render(
    createElement(TypedConfirmDialog, {
      open: true,
      onOpenChange,
      title: "Delete resource?",
      description: "This cannot be undone.",
      warning: createElement("p", null, "Retained resources remain."),
      onConfirm,
      ...props,
    }),
  );
  return {
    onOpenChange,
    onConfirm,
    async [Symbol.asyncDispose]() {
      await screen.unmount();
    },
  };
};

describe("TypedConfirmDialog", () => {
  it("validates trimmed exact lowercase confirmation text", () => {
    expect(isConfirmPhraseValid("confirm")).toBe(true);
    expect(isConfirmPhraseValid("  confirm  ")).toBe(true);
    expect(isConfirmPhraseValid("Confirm")).toBe(false);
    expect(isConfirmPhraseValid("confirm please")).toBe(false);
    expect(isConfirmPhraseValid("")).toBe(false);
  });

  it("keeps Delete disabled until the exact trimmed phrase is typed", async () => {
    await using dialog = await renderDialog();
    const button = alertDialogButton("Delete");
    expect(button.disabled).toBe(true);

    await typeInto(alertDialogInput(), "Confirm");
    expect(alertDialogButton("Delete").disabled).toBe(true);

    await typeInto(alertDialogInput(), "  confirm  ");
    expect(alertDialogButton("Delete").disabled).toBe(false);

    await act(async () => {
      alertDialogButton("Delete").click();
    });
    await flush();
    expect(dialog.onConfirm).toHaveBeenCalledTimes(1);
    expect(dialog.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("keeps the dialog open with an error after failure and allows retry", async () => {
    let attempts = 0;
    const onConfirm = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("Could not delete the stack.");
      }
    });
    await using dialog = await renderDialog({ onConfirm });

    await typeInto(alertDialogInput(), "confirm");
    await act(async () => {
      alertDialogButton("Delete").click();
    });
    await flush();
    expect(document.body.textContent).toContain("Could not delete the stack.");
    expect(document.body.textContent).toContain("Type confirm to confirm");
    expect(alertDialogInput().value).toBe("confirm");
    expect(dialog.onOpenChange).not.toHaveBeenCalledWith(false);
    expect(alertDialogButton("Delete").disabled).toBe(false);

    await act(async () => {
      alertDialogButton("Delete").click();
    });
    await flush();
    expect(onConfirm).toHaveBeenCalledTimes(2);
    await flush();
    expect(dialog.onOpenChange).toHaveBeenCalledWith(false);
  });
});
