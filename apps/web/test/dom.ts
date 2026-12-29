import { act } from "./render.ts";

export const findButtonByText = (
  root: ParentNode,
  label: string,
  exact = false,
): HTMLButtonElement => {
  const button = [...root.querySelectorAll("button")].find((candidate) =>
    exact
      ? candidate.textContent.trim() === label
      : candidate.textContent.includes(label),
  );
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error("Button not found: " + label);
  }
  return button;
};

export const typeInto = async (
  input: HTMLInputElement,
  value: string,
): Promise<void> => {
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
