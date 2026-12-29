import { Duration, Option, Redacted } from "effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import type { ConnectorCredentials } from "@opencode-bazook/client-runtime/connector/credentials";
import type { ConnectorState } from "@opencode-bazook/client-runtime/connector/session-state";
import {
  ConnectorStorageKey,
  makeConnectorStorage,
  type ConnectorKeyValueStorage,
} from "@opencode-bazook/client-runtime/connector/storage";
import type { ConnectorDescriptor } from "@opencode-bazook/contracts";

export const tokenA = "A".repeat(43);
export const tokenB = "B".repeat(43);
export const descriptor: ConnectorDescriptor = {
  name: "opencode-bazook",
  version: "0.1.0",
};

export const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

export const descriptorResponse = (): Response => jsonResponse(descriptor);

export const unauthorizedResponse = (): Response =>
  jsonResponse(
    {
      _tag: "ConnectorUnauthorized",
      message: "Missing or invalid bearer token",
      reason: "invalid_credential",
    },
    401,
  );

export const makeFakeStorage = () => {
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

export const installBrowserGlobals = (hash: string) => {
  const location = { pathname: "/connect", search: "?keep=1", hash };
  const replaceCalls: Array<{ data: unknown; url: string }> = [];
  const history = {
    state: { keep: true },
    replaceState: (
      data: unknown,
      _unused: string,
      url?: string | URL | null,
    ) => {
      const next = String(url ?? "");
      replaceCalls.push({ data, url: next });
      const parsed = new URL(next, "http://localhost:3000");
      location.pathname = parsed.pathname;
      location.search = parsed.search;
      location.hash = parsed.hash;
    },
  };
  const locationDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "location",
  );
  const historyDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "history",
  );
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: location,
  });
  Object.defineProperty(globalThis, "history", {
    configurable: true,
    value: history,
  });
  const restore = () => {
    if (locationDescriptor === undefined) {
      Reflect.deleteProperty(globalThis, "location");
    } else {
      Object.defineProperty(globalThis, "location", locationDescriptor);
    }
    if (historyDescriptor === undefined) {
      Reflect.deleteProperty(globalThis, "history");
    } else {
      Object.defineProperty(globalThis, "history", historyDescriptor);
    }
  };
  return { location, history, replaceCalls, restore };
};

export interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly authorization: string | null;
  readonly storedDuringRequest: string | null;
  readonly signal: AbortSignal | null;
}

export type FetchHandler = (
  request: RecordedRequest,
) => Response | Promise<Response>;

export interface HarnessOptions {
  readonly hash?: string;
  readonly stored?: { readonly token: string; readonly port: number };
  readonly handler?: FetchHandler;
  readonly timeout?: Duration.Input;
  readonly retryInterval?: Duration.Input;
  readonly healthInterval?: Duration.Input;
  readonly monitorInterval?: Duration.Input;
}

export interface ConnectorFactoryOptions {
  readonly sessionStorage: ConnectorKeyValueStorage;
  readonly fetch: typeof globalThis.fetch;
  readonly timeout?: Duration.Input;
  readonly retryInterval?: Duration.Input;
  readonly healthInterval?: Duration.Input;
  readonly monitorInterval?: Duration.Input;
}

export const deferredResponse = () => {
  let resolve: (response: Response) => void = () => {};
  const promise = new Promise<Response>((settled) => {
    resolve = settled;
  });
  return { promise, resolve };
};

export const flushAsync = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 25));

export const waitForAtomValue = <A>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<A>,
  predicate: (value: A) => boolean,
  action: () => void,
  label: string,
): Promise<A> =>
  new Promise((resolve, reject) => {
    let settled = false;
    let unsubscribe: () => void = () => {};
    const timeout = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      unsubscribe();
      reject(
        new Error(
          `Timed out waiting for ${label}: ` +
            JSON.stringify(registry.get(atom)),
        ),
      );
    }, 2_000);
    unsubscribe = registry.subscribe(atom, (value) => {
      if (settled || !predicate(value)) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      unsubscribe();
      resolve(value);
    });
    try {
      action();
    } catch (error) {
      clearTimeout(timeout);
      unsubscribe();
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });

export const delay = (millis: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, millis));

export const waitForCondition = async (
  predicate: () => boolean,
  label: string,
  timeoutMillis = 2_000,
): Promise<void> => {
  const deadline = Date.now() + timeoutMillis;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error("Timed out waiting for " + label);
    }
    await delay(5);
  }
};

export const waitForState = <StateAtom extends Atom.Atom<ConnectorState>>(
  registry: AtomRegistry.AtomRegistry,
  stateAtom: StateAtom,
  predicate: (state: ConnectorState) => boolean,
  action: () => void,
): Promise<ConnectorState> =>
  new Promise((resolve, reject) => {
    let settled = false;
    let unsubscribe: () => void = () => {};
    const timeout = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      unsubscribe();
      reject(
        new Error(
          "Timed out waiting for connector state: " +
            JSON.stringify(registry.get(stateAtom)),
        ),
      );
    }, 2_000);
    unsubscribe = registry.subscribe(stateAtom, (state) => {
      if (settled || !predicate(state)) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      unsubscribe();
      resolve(state);
    });
    try {
      action();
    } catch (error) {
      clearTimeout(timeout);
      unsubscribe();
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });

export const observeStates = <StateAtom extends Atom.Atom<ConnectorState>>(
  registry: AtomRegistry.AtomRegistry,
  stateAtom: StateAtom,
): ConnectorState[] => {
  const states: ConnectorState[] = [];
  registry.subscribe(stateAtom, (state) => states.push(state), {
    immediate: true,
  });
  return states;
};

export interface AtomHarness<Atoms> {
  readonly atoms: Atoms;
  readonly registry: AtomRegistry.AtomRegistry;
  readonly storage: ReturnType<typeof makeFakeStorage>;
  readonly browser: ReturnType<typeof installBrowserGlobals>;
  readonly requests: RecordedRequest[];
  readonly storedCredentials: () => ConnectorCredentials | undefined;
  readonly cleanup: () => void;
}

export const createAtomHarness = <Atoms>(
  options: HarnessOptions,
  createAtoms: (options: ConnectorFactoryOptions) => Atoms,
): AtomHarness<Atoms> => {
  const fakeStorage = makeFakeStorage();
  if (options.stored !== undefined) {
    makeConnectorStorage(fakeStorage.storage).save({
      token: Redacted.make(options.stored.token),
      port: options.stored.port,
    });
  }
  const browser = installBrowserGlobals(options.hash ?? "");
  const requests: RecordedRequest[] = [];
  const handler = options.handler ?? (() => descriptorResponse());
  const fetchImpl: typeof globalThis.fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    const request: RecordedRequest = {
      url:
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url,
      method: init?.method ?? "GET",
      authorization: headers.get("authorization"),
      storedDuringRequest: fakeStorage.data.get(ConnectorStorageKey) ?? null,
      signal: init?.signal ?? null,
    };
    requests.push(request);
    return handler(request);
  };
  const atoms = createAtoms({
    sessionStorage: fakeStorage.storage,
    fetch: fetchImpl,
    timeout: options.timeout,
    retryInterval: options.retryInterval,
    healthInterval: options.healthInterval,
    monitorInterval: options.monitorInterval,
  });
  const registry = AtomRegistry.make();
  const storedCredentials = (): ConnectorCredentials | undefined =>
    Option.getOrUndefined(makeConnectorStorage(fakeStorage.storage).load());
  const cleanup = () => {
    registry.dispose();
    browser.restore();
  };
  return {
    atoms,
    registry,
    storage: fakeStorage,
    browser,
    requests,
    storedCredentials,
    cleanup,
  };
};

export const withAtomHarness = async <Atoms>(
  options: HarnessOptions,
  createAtoms: (options: ConnectorFactoryOptions) => Atoms,
  run: (harness: AtomHarness<Atoms>) => Promise<void>,
): Promise<void> => {
  const harness = createAtomHarness(options, createAtoms);
  try {
    await run(harness);
  } finally {
    harness.cleanup();
  }
};
