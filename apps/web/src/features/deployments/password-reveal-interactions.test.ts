// @vitest-environment happy-dom
import { RegistryContext } from "@effect/atom-react";
import { ConnectorPasswordRevealUnavailable } from "@opencode-bazook/client-runtime/connector/failure";
import {
  makeConnectorStorage,
  type ConnectorKeyValueStorage,
} from "@opencode-bazook/client-runtime/connector/storage";
import type {
  ConnectorDescriptor,
  DeploymentPasswordReveal,
  PasswordRevealUnavailableReason,
} from "@opencode-bazook/contracts";
import { Redacted } from "effect";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createConnectorAtoms } from "#/lib/connector.ts";
import { DeploymentPasswordRevealSection } from "./components/DeploymentPasswordRevealSection.tsx";
import { useRevealDeploymentPassword } from "./hooks/use-reveal-deployment-password.ts";
import { PasswordRevealButtonLabel } from "./password-reveal.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const token = "A".repeat(43);
const descriptor: ConnectorDescriptor = {
  name: "opencode-bazook",
  version: "0.1.0",
};

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const descriptorResponse = (): Response => jsonResponse(descriptor);

const revealResponse = (password: string): Response =>
  new Response(JSON.stringify({ password }), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });

const deferred = <A>() => {
  let resolve: (value: A) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<A>((settleResolve, settleReject) => {
    resolve = settleResolve;
    reject = settleReject;
  });
  return { promise, resolve, reject };
};

const makeFakeStorage = () => {
  const data = new Map<string, string>();
  const calls: string[] = [];
  const storage: ConnectorKeyValueStorage = {
    getItem: (key) => {
      calls.push("get:" + key);
      return data.get(key) ?? null;
    },
    setItem: (key, value) => {
      calls.push("set:" + key);
      data.set(key, value);
    },
    removeItem: (key) => {
      calls.push("remove:" + key);
      data.delete(key);
    },
  };
  return { storage, data, calls };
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

const findPasswordInput = (container: HTMLElement): HTMLInputElement => {
  const input = container.querySelector(
    'input[aria-label="OpenCode password"]',
  );
  if (!(input instanceof HTMLInputElement)) {
    throw new Error("Password input not found");
  }
  return input;
};

const render = async (
  element: ReactNode,
): Promise<{
  readonly container: HTMLElement;
  readonly rerender: (next: ReactNode) => Promise<void>;
  readonly unmount: () => Promise<void>;
}> => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
  });
  let unmounted = false;
  return {
    container,
    rerender: async (next) => {
      await act(async () => {
        root.render(next);
      });
    },
    unmount: async () => {
      if (unmounted) {
        return;
      }
      unmounted = true;
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
};

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

const installClipboard = (writeText: (text: string) => Promise<void>) => {
  const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  return () => {
    if (previous === undefined) {
      Reflect.deleteProperty(navigator, "clipboard");
    } else {
      Object.defineProperty(navigator, "clipboard", previous);
    }
  };
};

const installExecCommand = (result: boolean) => {
  const previous = Object.getOwnPropertyDescriptor(document, "execCommand");
  Object.defineProperty(document, "execCommand", {
    configurable: true,
    value: () => result,
  });
  return () => {
    if (previous === undefined) {
      Reflect.deleteProperty(document, "execCommand");
    } else {
      Object.defineProperty(document, "execCommand", previous);
    }
  };
};

const renderedCleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (renderedCleanups.length > 0) {
    const cleanup = renderedCleanups.pop();
    await cleanup?.();
  }
  vi.restoreAllMocks();
});

const renderTracked = async (element: ReactNode) => {
  const rendered = await render(element);
  renderedCleanups.push(rendered.unmount);
  return rendered;
};

const renderSection = async (
  onRevealPassword: (id: string) => Promise<{ readonly password: string }>,
) =>
  renderTracked(
    createElement(DeploymentPasswordRevealSection, {
      id: "dep-1",
      reveal: { available: true },
      onRevealPassword,
    }),
  );

const expectNoStorageOrUrlWrites = (
  setItem: ReturnType<typeof vi.spyOn>,
  removeItem: ReturnType<typeof vi.spyOn>,
  pushState: ReturnType<typeof vi.spyOn>,
  replaceState: ReturnType<typeof vi.spyOn>,
  initialUrl: string,
) => {
  expect(setItem).not.toHaveBeenCalled();
  expect(removeItem).not.toHaveBeenCalled();
  expect(pushState).not.toHaveBeenCalled();
  expect(replaceState).not.toHaveBeenCalled();
  expect(window.location.href).toBe(initialUrl);
};

describe("DeploymentPasswordRevealSection interactions", () => {
  it("walks click through pending to password, copy, and hide without storage or URL writes", async () => {
    const initialUrl = window.location.href;
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const removeItem = vi.spyOn(Storage.prototype, "removeItem");
    const pushState = vi.spyOn(window.history, "pushState");
    const replaceState = vi.spyOn(window.history, "replaceState");
    const pending = deferred<{ readonly password: string }>();
    const onRevealPassword = vi.fn(() => pending.promise);
    const writeText = vi.fn(async (_text: string) => {});
    const restoreClipboard = installClipboard(writeText);
    try {
      const { container } = await renderSection(onRevealPassword);
      const revealButton = findButton(container, PasswordRevealButtonLabel);
      await act(async () => {
        revealButton.click();
        revealButton.click();
      });
      expect(onRevealPassword).toHaveBeenCalledTimes(1);
      expect(onRevealPassword).toHaveBeenCalledWith("dep-1");
      expect(container.textContent).toContain("Revealing password");
      expect(findButton(container, "Revealing password").disabled).toBe(true);

      await act(async () => {
        pending.resolve({ password: "generated-secret" });
        await pending.promise;
      });
      await flush();
      expect(findPasswordInput(container).value).toBe("generated-secret");

      await act(async () => {
        findButton(container, "Copy").click();
        await Promise.resolve();
      });
      await flush();
      expect(writeText).toHaveBeenCalledWith("generated-secret");
      expect(container.textContent).toContain("Password copied to clipboard.");
      expect(findButton(container, "Copied").textContent).toContain("Copied");

      await act(async () => {
        findButton(container, "Hide password").click();
      });
      expect(container.textContent).toContain("Password hidden");
      expect(container.textContent).not.toContain("generated-secret");
      expect(container.textContent).not.toContain(PasswordRevealButtonLabel);
      expectNoStorageOrUrlWrites(
        setItem,
        removeItem,
        pushState,
        replaceState,
        initialUrl,
      );
    } finally {
      restoreClipboard();
    }
  });

  it("maps already_revealed and permission_denied errors to terminal guidance", async () => {
    const terminalFailures: readonly {
      readonly reason: PasswordRevealUnavailableReason;
      readonly expected: string;
    }[] = [
      {
        reason: "already_revealed",
        expected: "Password was already revealed or is no longer available.",
      },
      {
        reason: "permission_denied",
        expected: "ssm:GetParameter",
      },
    ];
    for (const scenario of terminalFailures) {
      const error = new ConnectorPasswordRevealUnavailable({
        message: "Reveal unavailable",
        reason: scenario.reason,
      });
      const { container, unmount } = await renderTracked(
        createElement(DeploymentPasswordRevealSection, {
          id: "dep-1",
          reveal: { available: true },
          onRevealPassword: () => Promise.reject(error),
        }),
      );
      await act(async () => {
        findButton(container, PasswordRevealButtonLabel).click();
      });
      await flush();
      expect(container.textContent).toContain(scenario.expected);
      if (scenario.reason === "permission_denied") {
        expect(container.textContent).toContain("aws/ssm");
        expect(container.textContent).toContain("MOTD");
      }
      expect(container.textContent).not.toContain(PasswordRevealButtonLabel);
      await unmount();
    }
  });

  it("shows a copy failure outcome and allows retrying copy", async () => {
    const secret = "copy-retry-secret";
    let attempts = 0;
    const restoreClipboard = installClipboard(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("clipboard denied");
      }
    });
    const restoreExecCommand = installExecCommand(false);
    try {
      const { container } = await renderSection(async () => ({
        password: secret,
      }));
      await act(async () => {
        findButton(container, PasswordRevealButtonLabel).click();
      });
      await flush();
      await act(async () => {
        findButton(container, "Copy").click();
        await Promise.resolve();
      });
      await flush();
      expect(container.textContent).toContain(
        "Couldn't copy automatically. Select the password and copy it manually.",
      );
      expect(findButton(container, "Retry copy")).toBeDefined();

      await act(async () => {
        findButton(container, "Retry copy").click();
        await Promise.resolve();
      });
      await flush();
      expect(attempts).toBe(2);
      expect(container.textContent).toContain("Password copied to clipboard.");
      expect(findButton(container, "Copied")).toBeDefined();
    } finally {
      restoreExecCommand();
      restoreClipboard();
    }
  });

  it("discards a late password when the section id changes while reveal is pending", async () => {
    const pending = deferred<{ readonly password: string }>();
    const onRevealPassword = vi.fn((id: string) => {
      if (id === "dep-1") {
        return pending.promise;
      }
      return Promise.resolve({ password: "fresh-secret" });
    });
    const { container, rerender } = await renderTracked(
      createElement(DeploymentPasswordRevealSection, {
        id: "dep-1",
        reveal: { available: true },
        onRevealPassword,
      }),
    );
    await act(async () => {
      findButton(container, PasswordRevealButtonLabel).click();
    });
    expect(onRevealPassword).toHaveBeenCalledWith("dep-1");
    expect(container.textContent).toContain("Revealing password");

    await rerender(
      createElement(DeploymentPasswordRevealSection, {
        id: "dep-2",
        reveal: { available: true },
        onRevealPassword,
      }),
    );
    expect(container.textContent).toContain(PasswordRevealButtonLabel);
    expect(container.textContent).not.toContain("Revealing password");

    await act(async () => {
      pending.resolve({ password: "stale-secret" });
      await pending.promise;
    });
    await flush();
    expect(container.textContent).not.toContain("stale-secret");
    expect(
      container.querySelector('input[aria-label="OpenCode password"]'),
    ).toBeNull();

    await act(async () => {
      findButton(container, PasswordRevealButtonLabel).click();
    });
    await flush();
    expect(onRevealPassword).toHaveBeenLastCalledWith("dep-2");
    expect(findPasswordInput(container).value).toBe("fresh-secret");
    expect(container.textContent).not.toContain("stale-secret");
  });

  it("renders unavailable guidance when the reveal prop becomes unavailable and offers reveal again on recovery", async () => {
    const onRevealPassword = vi.fn(async () => ({
      password: "generated-secret",
    }));
    const elementFor = (reveal: DeploymentPasswordReveal) =>
      createElement(DeploymentPasswordRevealSection, {
        id: "dep-1",
        reveal,
        onRevealPassword,
      });
    const { container, rerender } = await renderTracked(
      elementFor({ available: true }),
    );
    expect(container.textContent).toContain(PasswordRevealButtonLabel);

    await rerender(
      elementFor({ available: false, reason: "existing_parameter" }),
    );
    expect(container.textContent).toContain(
      "Existing Secrets parameter retained; password is not revealed here.",
    );
    expect(container.textContent).toContain(
      "Retrieve the password from the Secrets parameter, SSM Session Manager, or the Instance MOTD for break-glass access.",
    );
    expect(container.textContent).not.toContain(PasswordRevealButtonLabel);

    await rerender(
      elementFor({ available: false, reason: "permission_denied" }),
    );
    expect(container.textContent).toContain("ssm:GetParameter");
    expect(container.textContent).toContain("aws/ssm");
    expect(container.textContent).not.toContain(
      "Existing Secrets parameter retained; password is not revealed here.",
    );
    expect(container.textContent).not.toContain(PasswordRevealButtonLabel);

    await rerender(elementFor({ available: true }));
    expect(container.textContent).toContain(PasswordRevealButtonLabel);
    expect(container.textContent).not.toContain("ssm:GetParameter");
  });

  it("removes retry from a generic reveal error when the reveal prop becomes unavailable", async () => {
    const onRevealPassword = vi.fn(async () => {
      throw new Error("transport failed");
    });
    const elementFor = (reveal: DeploymentPasswordReveal) =>
      createElement(DeploymentPasswordRevealSection, {
        id: "dep-1",
        reveal,
        onRevealPassword,
      });
    const { container, rerender } = await renderTracked(
      elementFor({ available: true }),
    );
    await act(async () => {
      findButton(container, PasswordRevealButtonLabel).click();
    });
    await flush();
    expect(container.textContent).toContain("Connector request failed");
    expect(findButton(container, PasswordRevealButtonLabel).disabled).toBe(
      false,
    );

    await rerender(elementFor({ available: false, reason: "not_succeeded" }));
    expect(container.textContent).toContain("Connector request failed");
    expect(container.textContent).not.toContain(PasswordRevealButtonLabel);
    expect(container.querySelector("button")).toBeNull();

    await rerender(elementFor({ available: true }));
    expect(findButton(container, PasswordRevealButtonLabel)).toBeDefined();
  });

  it("allows a retry after a generic reveal error to succeed once", async () => {
    let attempts = 0;
    const onRevealPassword = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("transport failed");
      }
      return { password: "retry-secret" };
    });
    const { container } = await renderTracked(
      createElement(DeploymentPasswordRevealSection, {
        id: "dep-1",
        reveal: { available: true },
        onRevealPassword,
      }),
    );
    await act(async () => {
      findButton(container, PasswordRevealButtonLabel).click();
    });
    await flush();
    expect(container.textContent).toContain("Connector request failed");

    await act(async () => {
      findButton(container, PasswordRevealButtonLabel).click();
    });
    await flush();
    expect(onRevealPassword).toHaveBeenCalledTimes(2);
    expect(findPasswordInput(container).value).toBe("retry-secret");
    expect(container.textContent).not.toContain("Connector request failed");
  });

  it("does not resurrect the password when a clipboard copy settles after hide", async () => {
    const secret = "deferred-copy-secret";
    const clipboard = deferred<undefined>();
    const restoreClipboard = installClipboard(() => clipboard.promise);
    try {
      const { container } = await renderSection(async () => ({
        password: secret,
      }));
      await act(async () => {
        findButton(container, PasswordRevealButtonLabel).click();
      });
      await flush();
      expect(findPasswordInput(container).value).toBe(secret);

      await act(async () => {
        findButton(container, "Copy").click();
      });
      expect(findPasswordInput(container).value).toBe(secret);

      await act(async () => {
        findButton(container, "Hide password").click();
      });
      expect(container.textContent).toContain("Password hidden");
      expect(container.textContent).not.toContain(secret);

      await act(async () => {
        clipboard.resolve(undefined);
        await clipboard.promise;
      });
      await flush();
      expect(container.textContent).toContain("Password hidden");
      expect(container.textContent).not.toContain(secret);
      expect(container.textContent).not.toContain(
        "Password copied to clipboard.",
      );
      expect(
        container.querySelector('input[aria-label="OpenCode password"]'),
      ).toBeNull();
      expect(container.textContent).not.toContain(PasswordRevealButtonLabel);
    } finally {
      restoreClipboard();
    }
  });

  it("stops pending work on unmount and never renders a late password", async () => {
    const pending = deferred<{ readonly password: string }>();
    const onRevealPassword = vi.fn(() => pending.promise);
    const { container, unmount } = await renderTracked(
      createElement(DeploymentPasswordRevealSection, {
        id: "dep-1",
        reveal: { available: true },
        onRevealPassword,
      }),
    );
    await act(async () => {
      findButton(container, PasswordRevealButtonLabel).click();
    });
    expect(container.textContent).toContain("Revealing password");
    await unmount();
    await act(async () => {
      pending.resolve({ password: "late-secret" });
      await pending.promise;
    });
    await flush();
    expect(container.textContent).not.toContain("late-secret");
    expect(document.body.textContent).not.toContain("late-secret");
  });

  it("ignores a pending reveal rejection after unmount without rendering an error", async () => {
    const pending = deferred<{ readonly password: string }>();
    const onRevealPassword = vi.fn(() => pending.promise);
    const { container, unmount } = await renderTracked(
      createElement(DeploymentPasswordRevealSection, {
        id: "dep-1",
        reveal: { available: true },
        onRevealPassword,
      }),
    );
    await act(async () => {
      findButton(container, PasswordRevealButtonLabel).click();
    });
    expect(container.textContent).toContain("Revealing password");
    await unmount();
    await act(async () => {
      pending.reject(new Error("late reveal failure"));
      await pending.promise.catch(() => undefined);
    });
    await flush();
    expect(container.textContent).not.toContain("Could not reveal password");
    expect(container.textContent).not.toContain("Connector request failed");
    expect(document.body.textContent).not.toContain(
      "Could not reveal password",
    );
  });
});

type ConnectorAtoms = ReturnType<typeof createConnectorAtoms>;

const AtomRevealSection = ({ atoms }: { readonly atoms: ConnectorAtoms }) => {
  const onRevealPassword = useRevealDeploymentPassword(
    atoms.revealDeploymentPasswordAtom,
  );
  return createElement(DeploymentPasswordRevealSection, {
    id: "dep-1",
    reveal: { available: true },
    onRevealPassword,
  });
};

const createRevealAtoms = (
  handler: (request: {
    readonly method: string;
    readonly url: string;
  }) => Promise<Response> | Response,
) => {
  const fake = makeFakeStorage();
  makeConnectorStorage(fake.storage).save({
    token: Redacted.make(token),
    port: 48456,
  });
  fake.calls.length = 0;
  const initialUrl = window.location.href;
  const fetchImpl: typeof globalThis.fetch = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    return handler({ method: init?.method ?? "GET", url });
  };
  const atoms = createConnectorAtoms({
    sessionStorage: fake.storage,
    fetch: fetchImpl,
  });
  const registry = AtomRegistry.make();
  return { atoms, registry, fake, initialUrl };
};

describe("interactive reveal orchestration with connector atoms", () => {
  it("reveals through the atom, clears the atom result immediately, and clears UI state on hide", async () => {
    const pending = deferred<Response>();
    const { atoms, registry, fake, initialUrl } = createRevealAtoms(
      (request) => {
        if (request.method === "POST") {
          return pending.promise;
        }
        return descriptorResponse();
      },
    );
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const removeItem = vi.spyOn(Storage.prototype, "removeItem");
    const pushState = vi.spyOn(window.history, "pushState");
    const replaceState = vi.spyOn(window.history, "replaceState");
    try {
      const { container, unmount } = await renderTracked(
        createElement(
          RegistryContext.Provider,
          { value: registry },
          createElement(AtomRevealSection, { atoms }),
        ),
      );
      await act(async () => {
        findButton(container, PasswordRevealButtonLabel).click();
      });
      const pendingResult = registry.get(atoms.revealDeploymentPasswordAtom);
      expect(pendingResult.waiting).toBe(true);
      expect(JSON.stringify(pendingResult)).not.toContain("atom-secret");
      expect(container.textContent).toContain("Revealing password");

      await act(async () => {
        pending.resolve(revealResponse("atom-secret"));
        await pending.promise;
      });
      await flush();
      expect(findPasswordInput(container).value).toBe("atom-secret");
      expect(
        AsyncResult.isSuccess(registry.get(atoms.revealDeploymentPasswordAtom)),
      ).toBe(false);
      expect(
        JSON.stringify(registry.get(atoms.revealDeploymentPasswordAtom)),
      ).not.toContain("atom-secret");

      await act(async () => {
        findButton(container, "Hide password").click();
      });
      expect(container.textContent).toContain("Password hidden");
      expect(container.textContent).not.toContain("atom-secret");
      await unmount();
      expect(
        JSON.stringify(registry.get(atoms.revealDeploymentPasswordAtom)),
      ).not.toContain("atom-secret");
      expect(fake.calls.some((call) => call.startsWith("set:"))).toBe(false);
      expect(fake.calls.some((call) => call.startsWith("remove:"))).toBe(false);
      expectNoStorageOrUrlWrites(
        setItem,
        removeItem,
        pushState,
        replaceState,
        initialUrl,
      );
    } finally {
      registry.dispose();
    }
  });

  it("clears the retained atom result when a pending reveal settles after unmount", async () => {
    const pending = deferred<Response>();
    const { atoms, registry, fake } = createRevealAtoms((request) => {
      if (request.method === "POST") {
        return pending.promise;
      }
      return descriptorResponse();
    });
    try {
      const { container, unmount } = await renderTracked(
        createElement(
          RegistryContext.Provider,
          { value: registry },
          createElement(AtomRevealSection, { atoms }),
        ),
      );
      await act(async () => {
        findButton(container, PasswordRevealButtonLabel).click();
      });
      expect(container.textContent).toContain("Revealing password");
      await unmount();
      await act(async () => {
        pending.resolve(revealResponse("late-atom-secret"));
        await pending.promise;
      });
      await flush();
      const deadline = Date.now() + 1_000;
      while (
        JSON.stringify(
          registry.get(atoms.revealDeploymentPasswordAtom),
        ).includes("late-atom-secret") &&
        Date.now() < deadline
      ) {
        await flush();
      }
      expect(
        JSON.stringify(registry.get(atoms.revealDeploymentPasswordAtom)),
      ).not.toContain("late-atom-secret");
      expect(
        AsyncResult.isSuccess(registry.get(atoms.revealDeploymentPasswordAtom)),
      ).toBe(false);
      expect(document.body.textContent).not.toContain("late-atom-secret");
      expect(fake.calls.some((call) => call.startsWith("set:"))).toBe(false);
    } finally {
      registry.dispose();
    }
  });

  it("renders permission_denied guidance for a typed 409 from the reveal atom", async () => {
    const requests: Array<{ readonly method: string; readonly url: string }> =
      [];
    const { atoms, registry, fake } = createRevealAtoms((request) => {
      requests.push(request);
      if (request.method === "POST") {
        return jsonResponse(
          {
            _tag: "ConnectorPasswordRevealUnavailable",
            reason: "permission_denied",
            message: "Operator lacks ssm:GetParameter permission",
          },
          409,
        );
      }
      return descriptorResponse();
    });
    try {
      const { container, unmount } = await renderTracked(
        createElement(
          RegistryContext.Provider,
          { value: registry },
          createElement(AtomRevealSection, { atoms }),
        ),
      );
      await act(async () => {
        findButton(container, PasswordRevealButtonLabel).click();
      });
      await flush();

      expect(
        requests.some(
          (request) =>
            request.method === "POST" &&
            request.url.includes("/deployments/dep-1/password/reveal"),
        ),
      ).toBe(true);
      expect(container.textContent).toContain("Password reveal unavailable");
      expect(container.textContent).toContain("ssm:GetParameter");
      expect(container.textContent).toContain("aws/ssm");
      expect(container.textContent).toContain("MOTD");
      expect(container.textContent).not.toContain(PasswordRevealButtonLabel);
      expect(fake.calls.some((call) => call.startsWith("set:"))).toBe(false);
      await unmount();
    } finally {
      registry.dispose();
    }
  });

  it("treats a bare 409 status body as a generic reveal error without inventing a reason", async () => {
    const { atoms, registry } = createRevealAtoms((request) => {
      if (request.method === "POST") {
        return new Response("busy", { status: 409 });
      }
      return descriptorResponse();
    });
    try {
      const { container, unmount } = await renderTracked(
        createElement(
          RegistryContext.Provider,
          { value: registry },
          createElement(AtomRevealSection, { atoms }),
        ),
      );
      await act(async () => {
        findButton(container, PasswordRevealButtonLabel).click();
      });
      await flush();

      expect(container.textContent).toContain("Could not reveal password");
      expect(container.textContent).toContain("Connector reported a conflict");
      expect(container.textContent).not.toContain(
        "Password reveal unavailable",
      );
      expect(container.textContent).not.toContain("ssm:GetParameter");
      expect(container.textContent).not.toContain("MOTD");
      expect(findButton(container, PasswordRevealButtonLabel).disabled).toBe(
        false,
      );
      await unmount();
    } finally {
      registry.dispose();
    }
  });
});
