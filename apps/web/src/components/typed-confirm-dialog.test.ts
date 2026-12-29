// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TypedConfirmDialog,
  isConfirmPhraseValid,
} from "./typed-confirm-dialog.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const renderedCleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (renderedCleanups.length > 0) {
    const cleanup = renderedCleanups.pop();
    await cleanup?.();
  }
  vi.restoreAllMocks();
});

const renderDialog = async (
  props: Partial<Parameters<typeof TypedConfirmDialog>[0]> = {},
) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onOpenChange = vi.fn();
  const onConfirm = vi.fn(async () => {});
  await act(async () => {
    root.render(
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
  });
  renderedCleanups.push(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
  return { onOpenChange, onConfirm };
};

const dialogButton = (label: string): HTMLButtonElement => {
  const button = [...document.body.querySelectorAll("button")].find(
    (candidate) => candidate.textContent.trim() === label,
  );
  if (button === undefined) {
    throw new Error("Dialog button not found: " + label);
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

describe("TypedConfirmDialog", () => {
  it("validates trimmed exact lowercase confirmation text", () => {
    expect(isConfirmPhraseValid("confirm")).toBe(true);
    expect(isConfirmPhraseValid("  confirm  ")).toBe(true);
    expect(isConfirmPhraseValid("Confirm")).toBe(false);
    expect(isConfirmPhraseValid("confirm please")).toBe(false);
    expect(isConfirmPhraseValid("")).toBe(false);
  });

  it("keeps Delete disabled until the exact trimmed phrase is typed", async () => {
    const { onConfirm, onOpenChange } = await renderDialog();
    const button = dialogButton("Delete");
    expect(button.disabled).toBe(true);

    await typeInto(dialogInput(), "Confirm");
    expect(dialogButton("Delete").disabled).toBe(true);

    await typeInto(dialogInput(), "  confirm  ");
    expect(dialogButton("Delete").disabled).toBe(false);

    await act(async () => {
      dialogButton("Delete").click();
    });
    await flush();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("keeps the dialog open with an error after failure and allows retry", async () => {
    let attempts = 0;
    const onConfirm = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("Could not delete the stack.");
      }
    });
    const { onOpenChange } = await renderDialog({ onConfirm });

    await typeInto(dialogInput(), "confirm");
    await act(async () => {
      dialogButton("Delete").click();
    });
    await flush();
    expect(document.body.textContent).toContain("Could not delete the stack.");
    expect(document.body.textContent).toContain("Type confirm to confirm");
    expect(dialogInput().value).toBe("confirm");
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(dialogButton("Delete").disabled).toBe(false);

    await act(async () => {
      dialogButton("Delete").click();
    });
    await flush();
    expect(onConfirm).toHaveBeenCalledTimes(2);
    await flush();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
