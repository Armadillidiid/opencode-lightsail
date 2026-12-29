import { findButtonByText } from "./dom.ts";

export const queryAlertDialog = (): HTMLElement | null => {
  const dialog = document.body.querySelector(
    '[data-slot="alert-dialog-content"]',
  );
  return dialog instanceof HTMLElement ? dialog : null;
};

export const alertDialog = (): HTMLElement => {
  const dialog = queryAlertDialog();
  if (dialog === null) {
    throw new Error("Alert dialog not found");
  }
  return dialog;
};

export const alertDialogInput = (): HTMLInputElement => {
  const input = alertDialog().querySelector("input");
  if (!(input instanceof HTMLInputElement)) {
    throw new Error("Dialog input not found");
  }
  return input;
};

export const alertDialogButton = (label: string): HTMLButtonElement =>
  findButtonByText(alertDialog(), label, true);
