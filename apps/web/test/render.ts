import { act as reactAct, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

export interface RenderedScreen extends AsyncDisposable {
  readonly container: HTMLElement;
  readonly rerender: (next: ReactNode) => Promise<void>;
  readonly unmount: () => Promise<void>;
}

export const act = async <T>(callback: () => T | Promise<T>): Promise<T> =>
  await reactAct(async () => await callback());

export const flush = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

export const render = async (element: ReactNode): Promise<RenderedScreen> => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let unmounted = false;
  const unmount = async (): Promise<void> => {
    if (unmounted) {
      return;
    }
    unmounted = true;
    try {
      await act(async () => {
        root.unmount();
      });
    } finally {
      container.remove();
    }
  };
  const screen: RenderedScreen = {
    container,
    rerender: async (next) => {
      await act(async () => {
        root.render(next);
      });
    },
    unmount,
    async [Symbol.asyncDispose]() {
      await unmount();
    },
  };
  try {
    await screen.rerender(element);
  } catch (error) {
    await unmount();
    throw error;
  }
  return screen;
};

export const waitFor = async (
  predicate: () => boolean,
  message: string,
  timeoutMs = 1_000,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate() && Date.now() < deadline) {
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 2);
      });
      await Promise.resolve();
      await Promise.resolve();
    });
  }
  if (!predicate()) {
    throw new Error("Timed out waiting for: " + message);
  }
};

export const waitForText = async (
  container: ParentNode,
  text: string,
): Promise<void> => {
  await waitFor(
    () => (container.textContent ?? "").includes(text),
    "text " + text,
  );
};
