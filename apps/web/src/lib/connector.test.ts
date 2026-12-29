import { describe, expect, it } from "vitest";
import { Duration, Option, Redacted } from "effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import {
  ConnectorStorageKey,
  makeConnectorStorage,
  type ConnectorKeyValueStorage,
} from "@opencode-bazook/client-runtime/connector/storage";
import type { ConnectorDescriptor } from "@opencode-bazook/contracts";
import type {
  ConnectorHealthState,
  ConnectorState,
} from "./connector-state.ts";
import { createConnectorAtoms } from "./connector.ts";

const tokenA = "A".repeat(43);
const tokenB = "B".repeat(43);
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

const unauthorizedResponse = (): Response =>
  jsonResponse(
    {
      _tag: "ConnectorUnauthorized",
      message: "Missing or invalid bearer token",
      reason: "invalid_credential",
    },
    401,
  );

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

const installBrowserGlobals = (hash: string) => {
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

interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly authorization: string | null;
  readonly storedDuringRequest: string | null;
  readonly signal: AbortSignal | null;
}

type FetchHandler = (request: RecordedRequest) => Response | Promise<Response>;

interface HarnessOptions {
  readonly hash?: string;
  readonly stored?: { readonly token: string; readonly port: number };
  readonly handler?: FetchHandler;
  readonly timeout?: Duration.Input;
  readonly retryInterval?: Duration.Input;
  readonly healthInterval?: Duration.Input;
}

const createHarness = (options: HarnessOptions = {}) => {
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
  const atoms = createConnectorAtoms({
    sessionStorage: fakeStorage.storage,
    fetch: fetchImpl,
    timeout: options.timeout,
    retryInterval: options.retryInterval,
    healthInterval: options.healthInterval,
  });
  const registry = AtomRegistry.make();
  const storedCredentials = () =>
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

type ConnectorAtoms = ReturnType<typeof createConnectorAtoms>;
type StateAtom = ConnectorAtoms["stateAtom"];

const waitForState = (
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

const observeStates = (
  registry: AtomRegistry.AtomRegistry,
  stateAtom: StateAtom,
): ConnectorState[] => {
  const states: ConnectorState[] = [];
  registry.subscribe(stateAtom, (state) => states.push(state), {
    immediate: true,
  });
  return states;
};

const deferredResponse = () => {
  let resolve: (response: Response) => void = () => {};
  const promise = new Promise<Response>((settled) => {
    resolve = settled;
  });
  return { promise, resolve };
};

const flushAsync = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 25));

const waitForAtomValue = <A>(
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

const delay = (millis: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, millis));

const waitForCondition = async (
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

const withHarness = async (
  options: HarnessOptions,
  run: (harness: ReturnType<typeof createHarness>) => Promise<void>,
): Promise<void> => {
  const harness = createHarness(options);
  try {
    await run(harness);
  } finally {
    harness.cleanup();
  }
};

describe("web connector orchestration", () => {
  it("prefers the fragment over stored credentials and strips it before requesting", () =>
    withHarness(
      {
        hash: "#token=" + tokenB + "&port=2222",
        stored: { token: tokenA, port: 1111 },
        handler: () => descriptorResponse(),
      },
      async ({
        atoms,
        registry,
        storage,
        browser,
        requests,
        storedCredentials,
      }) => {
        const states = observeStates(registry, atoms.stateAtom);
        const state = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.mount(atoms.initializeAtom);
          },
        );

        expect(state).toEqual({
          status: "connected",
          port: 2222,
          descriptor,
        });
        expect(requests).toHaveLength(1);
        expect(requests[0]?.url).toContain("http://127.0.0.1:2222/connector");
        expect(requests[0]?.authorization).toBe("Bearer " + tokenB);
        expect(requests[0]?.storedDuringRequest).toBe(
          JSON.stringify({ token: tokenA, port: 1111 }),
        );
        expect(browser.replaceCalls).toEqual([
          { data: { keep: true }, url: "/connect?keep=1" },
        ]);
        expect(browser.location.hash).toBe("");
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenB, port: 2222 }),
        );
        expect(storedCredentials()).toEqual({
          token: Redacted.make(tokenB),
          port: 2222,
        });

        const statuses = states.map((entry) => entry.status);
        expect(statuses).toContain("connecting");
        expect(statuses.indexOf("connecting")).toBeLessThan(
          statuses.indexOf("connected"),
        );
        expect(states.at(-1)).toEqual(state);
      },
    ));

  it("falls back to stored session credentials when no fragment is present", () =>
    withHarness(
      {
        hash: "",
        stored: { token: tokenA, port: 48456 },
      },
      async ({ atoms, registry, browser, requests, storedCredentials }) => {
        const state = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.mount(atoms.initializeAtom);
          },
        );

        expect(state).toEqual({
          status: "connected",
          port: 48456,
          descriptor,
        });
        expect(requests).toHaveLength(1);
        expect(requests[0]?.url).toContain("http://127.0.0.1:48456/connector");
        expect(requests[0]?.authorization).toBe("Bearer " + tokenA);
        expect(browser.replaceCalls).toHaveLength(0);
        expect(storedCredentials()).toEqual({
          token: Redacted.make(tokenA),
          port: 48456,
        });
      },
    ));

  it("reports disconnected without requesting when there is no fragment or session", () =>
    withHarness(
      { hash: "" },
      async ({ atoms, registry, requests, storedCredentials }) => {
        const state = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "disconnected",
          () => {
            registry.mount(atoms.initializeAtom);
          },
        );

        expect(state).toEqual({ status: "disconnected" });
        expect(requests).toHaveLength(0);
        expect(storedCredentials()).toBeUndefined();
      },
    ));

  it("maps a malformed fragment to a notice, strips it, and does not request", () =>
    withHarness(
      { hash: "#port=48456" },
      async ({ atoms, registry, browser, requests }) => {
        const state = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "disconnected",
          () => {
            registry.mount(atoms.initializeAtom);
          },
        );

        expect(state).toEqual({
          status: "disconnected",
          notice: "malformed-fragment",
        });
        expect(browser.replaceCalls).toEqual([
          { data: { keep: true }, url: "/connect?keep=1" },
        ]);
        expect(requests).toHaveLength(0);
      },
    ));

  it.each([
    ["malformed-fragment", "#port=48456"],
    ["invalid-token-fragment", "#token=bad%20token&port=48456"],
    ["invalid-port-fragment", "#token=" + tokenA + "&port=99999"],
  ] as const)(
    "clears a previously stored session when a fragment fails with %s",
    (notice, hash) =>
      withHarness(
        {
          hash,
          stored: { token: tokenA, port: 1111 },
          handler: () => descriptorResponse(),
        },
        async ({
          atoms,
          registry,
          browser,
          storage,
          requests,
          storedCredentials,
        }) => {
          const state = await waitForState(
            registry,
            atoms.stateAtom,
            (next) => next.status === "disconnected",
            () => {
              registry.mount(atoms.initializeAtom);
            },
          );

          expect(state).toEqual({
            status: "disconnected",
            notice,
          });
          expect(browser.replaceCalls).toEqual([
            { data: { keep: true }, url: "/connect?keep=1" },
          ]);
          expect(requests).toHaveLength(0);
          expect(storage.data.has(ConnectorStorageKey)).toBe(false);
          expect(storedCredentials()).toBeUndefined();
        },
      ),
  );

  it("clears credentials and reports invalid-token on a 401 response", () =>
    withHarness(
      {
        hash: "#token=" + tokenA + "&port=48456",
        handler: () => unauthorizedResponse(),
      },
      async ({ atoms, registry, storage, storedCredentials }) => {
        const state = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "invalid-token",
          () => {
            registry.mount(atoms.initializeAtom);
          },
        );

        expect(state).toEqual({ status: "invalid-token", port: 48456 });
        expect(storage.data.has(ConnectorStorageKey)).toBe(false);
        expect(storedCredentials()).toBeUndefined();
      },
    ));

  it("does not persist an unreachable fragment candidate when no session exists", () =>
    withHarness(
      {
        hash: "#token=" + tokenB + "&port=2222",
        handler: () => {
          throw new TypeError("fetch failed");
        },
      },
      async ({ atoms, registry, storage, requests, storedCredentials }) => {
        const state = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "unreachable",
          () => {
            registry.mount(atoms.initializeAtom);
          },
        );

        expect(state).toEqual({
          status: "unreachable",
          port: 2222,
          reason: "unreachable",
        });
        expect(requests).toHaveLength(1);
        expect(requests[0]?.authorization).toBe("Bearer " + tokenB);
        expect(requests[0]?.storedDuringRequest).toBeNull();
        expect(storage.calls.filter((call) => call.startsWith("set:"))).toEqual(
          [],
        );
        expect(storage.data.has(ConnectorStorageKey)).toBe(false);
        expect(storedCredentials()).toBeUndefined();
      },
    ));

  it("retries an unreachable fragment candidate from memory and saves only after success", () => {
    let attempts = 0;
    const handler: FetchHandler = () => {
      attempts += 1;
      if (attempts === 1) {
        throw new TypeError("fetch failed");
      }
      return descriptorResponse();
    };
    return withHarness(
      {
        hash: "#token=" + tokenB + "&port=2222",
        handler,
      },
      async ({ atoms, registry, storage, requests, storedCredentials }) => {
        const unreachable = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "unreachable",
          () => {
            registry.mount(atoms.initializeAtom);
          },
        );
        expect(unreachable).toEqual({
          status: "unreachable",
          port: 2222,
          reason: "unreachable",
        });
        expect(storage.data.has(ConnectorStorageKey)).toBe(false);

        registry.mount(atoms.revalidateAtom);
        const connected = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.set(atoms.revalidateAtom, null);
          },
        );

        expect(connected).toEqual({
          status: "connected",
          port: 2222,
          descriptor,
        });
        expect(requests).toHaveLength(2);
        expect(requests[1]?.url).toContain("http://127.0.0.1:2222/connector");
        expect(requests[1]?.authorization).toBe("Bearer " + tokenB);
        expect(requests[1]?.storedDuringRequest).toBeNull();
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenB, port: 2222 }),
        );
        expect(storedCredentials()).toEqual({
          token: Redacted.make(tokenB),
          port: 2222,
        });
      },
    );
  });

  it("leaves an existing saved connection untouched when a fragment candidate is unreachable", () =>
    withHarness(
      {
        hash: "#token=" + tokenB + "&port=2222",
        stored: { token: tokenA, port: 1111 },
        handler: () => {
          throw new TypeError("fetch failed");
        },
      },
      async ({ atoms, registry, storage, requests, storedCredentials }) => {
        const state = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "unreachable",
          () => {
            registry.mount(atoms.initializeAtom);
          },
        );

        expect(state).toEqual({
          status: "unreachable",
          port: 2222,
          reason: "unreachable",
        });
        expect(requests).toHaveLength(1);
        expect(requests[0]?.authorization).toBe("Bearer " + tokenB);
        expect(requests[0]?.storedDuringRequest).toBe(
          JSON.stringify({ token: tokenA, port: 1111 }),
        );
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenA, port: 1111 }),
        );
        expect(storedCredentials()).toEqual({
          token: Redacted.make(tokenA),
          port: 1111,
        });
      },
    ));

  it("preserves a previously saved connection when a fragment candidate is rejected with 401", () =>
    withHarness(
      {
        hash: "#token=" + tokenB + "&port=2222",
        stored: { token: tokenA, port: 1111 },
        handler: () => unauthorizedResponse(),
      },
      async ({ atoms, registry, storage, requests, storedCredentials }) => {
        const state = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "invalid-token",
          () => {
            registry.mount(atoms.initializeAtom);
          },
        );

        expect(state).toEqual({ status: "invalid-token", port: 2222 });
        expect(requests).toHaveLength(1);
        expect(requests[0]?.authorization).toBe("Bearer " + tokenB);
        expect(requests[0]?.storedDuringRequest).toBe(
          JSON.stringify({ token: tokenA, port: 1111 }),
        );
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenA, port: 1111 }),
        );
        expect(storedCredentials()).toEqual({
          token: Redacted.make(tokenA),
          port: 1111,
        });
      },
    ));

  it("revalidates stored credentials and preserves the previous snapshot on failure", () => {
    let attempts = 0;
    const handler: FetchHandler = () => {
      attempts += 1;
      if (attempts === 1) {
        return descriptorResponse();
      }
      throw new TypeError("fetch failed");
    };
    return withHarness(
      {
        stored: { token: tokenA, port: 48456 },
        handler,
      },
      async ({ atoms, registry, requests }) => {
        registry.mount(atoms.revalidateAtom);
        const states = observeStates(registry, atoms.stateAtom);

        const connected = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.set(atoms.revalidateAtom, null);
          },
        );
        expect(connected).toEqual({
          status: "connected",
          port: 48456,
          descriptor,
        });
        expect(requests).toHaveLength(1);

        const lost = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connection-lost",
          () => {
            registry.set(atoms.revalidateAtom, {
              descriptor,
              port: 48456,
            });
          },
        );
        expect(lost).toEqual({
          status: "connection-lost",
          port: 48456,
          descriptor,
        });
        expect(
          states.some(
            (entry) =>
              entry.status === "connecting" && entry.previous !== undefined,
          ),
        ).toBe(true);
      },
    );
  });

  it("reports disconnected on revalidate when no stored credentials exist", () =>
    withHarness({}, async ({ atoms, registry, requests }) => {
      registry.mount(atoms.revalidateAtom);
      const state = await waitForState(
        registry,
        atoms.stateAtom,
        (next) => next.status === "disconnected",
        () => {
          registry.set(atoms.revalidateAtom, null);
        },
      );

      expect(state).toEqual({ status: "disconnected" });
      expect(requests).toHaveLength(0);
    }));

  it("clears stored credentials when revalidation is rejected with 401", () =>
    withHarness(
      {
        stored: { token: tokenA, port: 48456 },
        handler: () => unauthorizedResponse(),
      },
      async ({ atoms, registry, storage, storedCredentials }) => {
        registry.mount(atoms.revalidateAtom);
        const state = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "invalid-token",
          () => {
            registry.set(atoms.revalidateAtom, null);
          },
        );

        expect(state).toEqual({ status: "invalid-token", port: 48456 });
        expect(storage.data.has(ConnectorStorageKey)).toBe(false);
        expect(storedCredentials()).toBeUndefined();
      },
    ));

  it("disconnect clears stored credentials and resets UI state", () =>
    withHarness(
      {
        hash: "#token=" + tokenA + "&port=48456",
      },
      async ({ atoms, registry, storage, requests, storedCredentials }) => {
        await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.mount(atoms.initializeAtom);
          },
        );
        registry.mount(atoms.disconnectAtom);

        const state = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "disconnected",
          () => {
            registry.set(atoms.disconnectAtom, undefined);
          },
        );

        expect(state).toEqual({ status: "disconnected" });
        expect(storage.data.has(ConnectorStorageKey)).toBe(false);
        expect(storedCredentials()).toBeUndefined();
        expect(requests).toHaveLength(1);
      },
    ));
});

describe("web connector manual authentication", () => {
  it("validates a manual token and persists the confirmed connection", () =>
    withHarness(
      {},
      async ({ atoms, registry, storage, requests, storedCredentials }) => {
        const states = observeStates(registry, atoms.stateAtom);
        registry.mount(atoms.authenticateAtom);

        const state = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.set(atoms.authenticateAtom, {
              token: Redacted.make(tokenB),
              port: 2222,
            });
          },
        );

        expect(state).toEqual({
          status: "connected",
          port: 2222,
          descriptor,
        });
        expect(requests).toHaveLength(1);
        expect(requests[0]?.url).toContain("http://127.0.0.1:2222/connector");
        expect(requests[0]?.authorization).toBe("Bearer " + tokenB);
        expect(requests[0]?.storedDuringRequest).toBeNull();
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenB, port: 2222 }),
        );
        expect(storedCredentials()).toEqual({
          token: Redacted.make(tokenB),
          port: 2222,
        });
        expect(states.some((entry) => entry.status === "connecting")).toBe(
          true,
        );
        expect(JSON.stringify(state)).not.toContain(tokenB);
        expect(JSON.stringify(states)).not.toContain(tokenB);
      },
    ));

  it("preserves a previously saved connection when a manual attempt is rejected with 401", () =>
    withHarness(
      {
        stored: { token: tokenA, port: 1111 },
        handler: () => unauthorizedResponse(),
      },
      async ({ atoms, registry, storage, requests, storedCredentials }) => {
        registry.mount(atoms.authenticateAtom);
        const state = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "invalid-token",
          () => {
            registry.set(atoms.authenticateAtom, {
              token: Redacted.make(tokenB),
              port: 2222,
            });
          },
        );

        expect(state).toEqual({ status: "invalid-token", port: 2222 });
        expect(requests).toHaveLength(1);
        expect(requests[0]?.authorization).toBe("Bearer " + tokenB);
        expect(requests[0]?.storedDuringRequest).toBe(
          JSON.stringify({ token: tokenA, port: 1111 }),
        );
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenA, port: 1111 }),
        );
        expect(storedCredentials()).toEqual({
          token: Redacted.make(tokenA),
          port: 1111,
        });
        expect(JSON.stringify(state)).not.toContain(tokenB);
      },
    ));

  it("keeps a failed manual token only in memory and reconnects with it on Retry now", () => {
    let attempts = 0;
    const handler: FetchHandler = () => {
      attempts += 1;
      if (attempts === 1) {
        throw new TypeError("fetch failed");
      }
      return descriptorResponse();
    };
    return withHarness(
      { handler },
      async ({ atoms, registry, storage, requests, storedCredentials }) => {
        registry.mount(atoms.authenticateAtom);
        registry.mount(atoms.revalidateAtom);

        const failed = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "unreachable",
          () => {
            registry.set(atoms.authenticateAtom, {
              token: Redacted.make(tokenB),
              port: 2222,
            });
          },
        );

        expect(failed).toEqual({
          status: "unreachable",
          port: 2222,
          reason: "unreachable",
        });
        expect(requests).toHaveLength(1);
        expect(requests[0]?.authorization).toBe("Bearer " + tokenB);
        expect(requests[0]?.storedDuringRequest).toBeNull();
        expect(storage.data.has(ConnectorStorageKey)).toBe(false);
        expect(storedCredentials()).toBeUndefined();

        const connected = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.set(atoms.revalidateAtom, null);
          },
        );

        expect(connected).toEqual({
          status: "connected",
          port: 2222,
          descriptor,
        });
        expect(requests).toHaveLength(2);
        expect(requests[1]?.authorization).toBe("Bearer " + tokenB);
        expect(requests[1]?.url).toContain("http://127.0.0.1:2222/connector");
        expect(requests[1]?.storedDuringRequest).toBeNull();
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenB, port: 2222 }),
        );
        expect(storedCredentials()).toEqual({
          token: Redacted.make(tokenB),
          port: 2222,
        });
      },
    );
  });

  it("keeps a failed manual token across repeated auto retries until it connects", () => {
    let attempts = 0;
    const handler: FetchHandler = () => {
      attempts += 1;
      if (attempts < 3) {
        throw new TypeError("fetch failed");
      }
      return descriptorResponse();
    };
    return withHarness(
      { handler },
      async ({ atoms, registry, storage, requests }) => {
        registry.mount(atoms.authenticateAtom);
        registry.mount(atoms.revalidateAtom);

        const first = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "unreachable",
          () => {
            registry.set(atoms.authenticateAtom, {
              token: Redacted.make(tokenB),
              port: 2222,
            });
          },
        );
        const second = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "unreachable",
          () => {
            registry.set(atoms.revalidateAtom, null);
          },
        );

        expect(second).toEqual(first);
        expect(requests).toHaveLength(2);
        expect(
          requests.every(
            (request) =>
              request.authorization === "Bearer " + tokenB &&
              request.url.includes("http://127.0.0.1:2222/connector") &&
              request.storedDuringRequest === null,
          ),
        ).toBe(true);
        expect(storage.data.has(ConnectorStorageKey)).toBe(false);

        const connected = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.set(atoms.revalidateAtom, null);
          },
        );

        expect(connected).toEqual({
          status: "connected",
          port: 2222,
          descriptor,
        });
        expect(requests).toHaveLength(3);
        expect(requests[2]?.authorization).toBe("Bearer " + tokenB);
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenB, port: 2222 }),
        );
      },
    );
  });

  it("retries a failed manual token instead of a stale stored session", () => {
    let attempts = 0;
    const handler: FetchHandler = (request) => {
      if (request.authorization === "Bearer " + tokenA) {
        return descriptorResponse();
      }
      attempts += 1;
      if (attempts === 1) {
        throw new TypeError("fetch failed");
      }
      return descriptorResponse();
    };
    return withHarness(
      {
        stored: { token: tokenA, port: 1111 },
        handler,
      },
      async ({ atoms, registry, storage, requests }) => {
        await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.mount(atoms.initializeAtom);
          },
        );
        registry.mount(atoms.authenticateAtom);
        registry.mount(atoms.revalidateAtom);

        const lost = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connection-lost",
          () => {
            registry.set(atoms.authenticateAtom, {
              token: Redacted.make(tokenB),
              port: 2222,
            });
          },
        );

        expect(lost).toEqual({
          status: "connection-lost",
          port: 2222,
          descriptor,
        });
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenA, port: 1111 }),
        );

        const connected = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.set(atoms.revalidateAtom, {
              descriptor,
              port: 2222,
            });
          },
        );

        expect(connected).toEqual({
          status: "connected",
          port: 2222,
          descriptor,
        });
        expect(requests).toHaveLength(3);
        expect(requests[1]?.authorization).toBe("Bearer " + tokenB);
        expect(requests[2]?.authorization).toBe("Bearer " + tokenB);
        expect(requests[2]?.url).toContain("http://127.0.0.1:2222/connector");
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenB, port: 2222 }),
        );
      },
    );
  });

  it("clears a failed manual token after a terminal rejection", () =>
    withHarness(
      {
        handler: () => unauthorizedResponse(),
      },
      async ({ atoms, registry, storage, requests }) => {
        registry.mount(atoms.authenticateAtom);
        registry.mount(atoms.revalidateAtom);

        await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "invalid-token",
          () => {
            registry.set(atoms.authenticateAtom, {
              token: Redacted.make(tokenB),
              port: 2222,
            });
          },
        );
        const disconnected = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "disconnected",
          () => {
            registry.set(atoms.revalidateAtom, null);
          },
        );

        expect(disconnected).toEqual({ status: "disconnected" });
        expect(requests).toHaveLength(1);
        expect(storage.data.has(ConnectorStorageKey)).toBe(false);
      },
    ));

  it("clears a failed manual token on disconnect", () =>
    withHarness(
      {
        handler: () => {
          throw new TypeError("fetch failed");
        },
      },
      async ({ atoms, registry, storage, requests }) => {
        registry.mount(atoms.authenticateAtom);
        registry.mount(atoms.revalidateAtom);
        registry.mount(atoms.disconnectAtom);

        await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "unreachable",
          () => {
            registry.set(atoms.authenticateAtom, {
              token: Redacted.make(tokenB),
              port: 2222,
            });
          },
        );
        const disconnected = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "disconnected",
          () => {
            registry.set(atoms.disconnectAtom, undefined);
          },
        );
        expect(disconnected).toEqual({ status: "disconnected" });

        // Revalidate after disconnect must not resurrect the manual token.
        registry.set(atoms.revalidateAtom, null);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(registry.get(atoms.stateAtom)).toEqual({
          status: "disconnected",
        });
        expect(requests).toHaveLength(1);
        expect(storage.data.has(ConnectorStorageKey)).toBe(false);
      },
    ));

  it("does not overwrite a verified connection when a manual candidate is unreachable", () => {
    const handler: FetchHandler = (request) => {
      if (request.authorization === "Bearer " + tokenA) {
        return descriptorResponse();
      }
      throw new TypeError("fetch failed");
    };
    return withHarness(
      {
        stored: { token: tokenA, port: 1111 },
        handler,
      },
      async ({ atoms, registry, storage, requests, storedCredentials }) => {
        const connected = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.mount(atoms.initializeAtom);
          },
        );
        expect(connected.status).toBe("connected");

        registry.mount(atoms.authenticateAtom);
        const lost = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connection-lost",
          () => {
            registry.set(atoms.authenticateAtom, {
              token: Redacted.make(tokenB),
              port: 2222,
            });
          },
        );

        expect(lost).toEqual({
          status: "connection-lost",
          port: 2222,
          descriptor,
        });
        expect(requests).toHaveLength(2);
        expect(requests[1]?.authorization).toBe("Bearer " + tokenB);
        expect(requests[1]?.storedDuringRequest).toBe(
          JSON.stringify({ token: tokenA, port: 1111 }),
        );
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenA, port: 1111 }),
        );
        expect(storedCredentials()).toEqual({
          token: Redacted.make(tokenA),
          port: 1111,
        });
      },
    );
  });

  it("retries an unreachable manual candidate without falling back to storage or disconnecting", () => {
    let attempts = 0;
    const handler: FetchHandler = () => {
      attempts += 1;
      if (attempts === 1) {
        throw new TypeError("fetch failed");
      }
      return descriptorResponse();
    };
    return withHarness(
      { handler },
      async ({ atoms, registry, storage, requests, storedCredentials }) => {
        registry.mount(atoms.authenticateAtom);
        registry.mount(atoms.revalidateAtom);
        const states = observeStates(registry, atoms.stateAtom);

        const unreachable = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "unreachable",
          () => {
            registry.set(atoms.authenticateAtom, {
              token: Redacted.make(tokenB),
              port: 2222,
            });
          },
        );
        expect(unreachable).toEqual({
          status: "unreachable",
          port: 2222,
          reason: "unreachable",
        });
        expect(storage.data.has(ConnectorStorageKey)).toBe(false);

        const connected = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.set(atoms.revalidateAtom, null);
          },
        );
        expect(connected).toEqual({
          status: "connected",
          port: 2222,
          descriptor,
        });
        expect(requests).toHaveLength(2);
        expect(
          requests.every(
            (request) => request.authorization === "Bearer " + tokenB,
          ),
        ).toBe(true);
        expect(requests[1]?.url).toContain("http://127.0.0.1:2222/connector");
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenB, port: 2222 }),
        );
        expect(storedCredentials()).toEqual({
          token: Redacted.make(tokenB),
          port: 2222,
        });
        const unreachableIndex = states.findIndex(
          (entry) => entry.status === "unreachable",
        );
        expect(
          states
            .slice(unreachableIndex + 1)
            .some((entry) => entry.status === "disconnected"),
        ).toBe(false);
      },
    );
  });

  it("retries an unreachable manual candidate instead of an older stored connection", () => {
    let candidateAttempts = 0;
    const handler: FetchHandler = (request) => {
      if (request.authorization === "Bearer " + tokenB) {
        candidateAttempts += 1;
        if (candidateAttempts === 1) {
          throw new TypeError("fetch failed");
        }
      }
      return descriptorResponse();
    };
    return withHarness(
      {
        stored: { token: tokenA, port: 1111 },
        handler,
      },
      async ({ atoms, registry, storage, requests, storedCredentials }) => {
        registry.mount(atoms.authenticateAtom);
        registry.mount(atoms.revalidateAtom);

        const unreachable = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "unreachable",
          () => {
            registry.set(atoms.authenticateAtom, {
              token: Redacted.make(tokenB),
              port: 2222,
            });
          },
        );
        expect(unreachable).toEqual({
          status: "unreachable",
          port: 2222,
          reason: "unreachable",
        });
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenA, port: 1111 }),
        );

        const connected = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.set(atoms.revalidateAtom, null);
          },
        );
        expect(connected).toEqual({
          status: "connected",
          port: 2222,
          descriptor,
        });
        expect(requests).toHaveLength(2);
        expect(
          requests.every(
            (request) => request.authorization === "Bearer " + tokenB,
          ),
        ).toBe(true);
        expect(requests[1]?.url).toContain("http://127.0.0.1:2222/connector");
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenB, port: 2222 }),
        );
        expect(storedCredentials()).toEqual({
          token: Redacted.make(tokenB),
          port: 2222,
        });
      },
    );
  });
});

describe("web connector operation sequencing", () => {
  it("ignores a stale failed retry after manual authentication succeeds", () => {
    const staleRetry = deferredResponse();
    let markRetryStarted: () => void = () => {};
    const retryStarted = new Promise<void>((resolve) => {
      markRetryStarted = resolve;
    });
    return withHarness(
      {
        stored: { token: tokenA, port: 1111 },
        handler: (request) => {
          if (request.authorization === "Bearer " + tokenA) {
            markRetryStarted();
            return staleRetry.promise;
          }
          return descriptorResponse();
        },
      },
      async ({ atoms, registry, storage, requests, storedCredentials }) => {
        registry.mount(atoms.revalidateAtom);
        registry.mount(atoms.authenticateAtom);

        await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connecting" && next.port === 1111,
          () => {
            registry.set(atoms.revalidateAtom, null);
          },
        );
        await retryStarted;

        const connected = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.set(atoms.authenticateAtom, {
              token: Redacted.make(tokenB),
              port: 2222,
            });
          },
        );
        expect(connected).toEqual({
          status: "connected",
          port: 2222,
          descriptor,
        });
        expect(requests).toHaveLength(2);

        staleRetry.resolve(unauthorizedResponse());
        await flushAsync();

        expect(registry.get(atoms.stateAtom)).toEqual(connected);
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenB, port: 2222 }),
        );
        expect(storedCredentials()).toEqual({
          token: Redacted.make(tokenB),
          port: 2222,
        });
      },
    );
  });

  it("ignores a stale successful manual submission after a newer one succeeds", () => {
    const staleManual = deferredResponse();
    let markStaleStarted: () => void = () => {};
    const staleStarted = new Promise<void>((resolve) => {
      markStaleStarted = resolve;
    });
    return withHarness(
      {
        handler: (request) => {
          if (request.authorization === "Bearer " + tokenA) {
            markStaleStarted();
            return staleManual.promise;
          }
          return descriptorResponse();
        },
      },
      async ({ atoms, registry, storage, requests, storedCredentials }) => {
        registry.mount(atoms.authenticateAtom);

        await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connecting" && next.port === 1111,
          () => {
            registry.set(atoms.authenticateAtom, {
              token: Redacted.make(tokenA),
              port: 1111,
            });
          },
        );
        await staleStarted;

        const connected = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected" && next.port === 2222,
          () => {
            registry.set(atoms.authenticateAtom, {
              token: Redacted.make(tokenB),
              port: 2222,
            });
          },
        );
        expect(connected).toEqual({
          status: "connected",
          port: 2222,
          descriptor,
        });
        expect(requests).toHaveLength(2);

        staleManual.resolve(descriptorResponse());
        await flushAsync();

        expect(registry.get(atoms.stateAtom)).toEqual(connected);
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenB, port: 2222 }),
        );
        expect(storedCredentials()).toEqual({
          token: Redacted.make(tokenB),
          port: 2222,
        });
      },
    );
  });

  it("ignores a stale failed retry after disconnect clears credentials", () => {
    const staleRetry = deferredResponse();
    let markRetryStarted: () => void = () => {};
    const retryStarted = new Promise<void>((resolve) => {
      markRetryStarted = resolve;
    });
    return withHarness(
      {
        stored: { token: tokenA, port: 1111 },
        handler: (request) => {
          if (request.authorization === "Bearer " + tokenA) {
            markRetryStarted();
            return staleRetry.promise;
          }
          return descriptorResponse();
        },
      },
      async ({ atoms, registry, storage, storedCredentials }) => {
        registry.mount(atoms.revalidateAtom);
        registry.mount(atoms.disconnectAtom);

        await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connecting" && next.port === 1111,
          () => {
            registry.set(atoms.revalidateAtom, null);
          },
        );
        await retryStarted;

        const disconnected = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "disconnected",
          () => {
            registry.set(atoms.disconnectAtom, undefined);
          },
        );
        expect(storage.data.has(ConnectorStorageKey)).toBe(false);

        staleRetry.resolve(unauthorizedResponse());
        await flushAsync();

        expect(registry.get(atoms.stateAtom)).toEqual(disconnected);
        expect(storage.data.has(ConnectorStorageKey)).toBe(false);
        expect(storedCredentials()).toBeUndefined();
      },
    );
  });
  it("does not let a retry supersede an in-flight manual authentication", () => {
    const manualResponse = deferredResponse();
    let markManualStarted: () => void = () => {};
    const manualStarted = new Promise<void>((resolve) => {
      markManualStarted = resolve;
    });
    return withHarness(
      {
        stored: { token: tokenA, port: 1111 },
        handler: (request) => {
          if (request.authorization === "Bearer " + tokenB) {
            markManualStarted();
            return manualResponse.promise;
          }
          return descriptorResponse();
        },
      },
      async ({ atoms, registry, storage, requests, storedCredentials }) => {
        registry.mount(atoms.authenticateAtom);
        registry.mount(atoms.revalidateAtom);

        await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connecting" && next.port === 2222,
          () => {
            registry.set(atoms.authenticateAtom, {
              token: Redacted.make(tokenB),
              port: 2222,
            });
          },
        );
        await manualStarted;

        registry.set(atoms.revalidateAtom, null);
        await flushAsync();
        expect(requests).toHaveLength(1);
        expect(registry.get(atoms.stateAtom)).toEqual({
          status: "connecting",
          port: 2222,
        });

        const connected = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            manualResponse.resolve(descriptorResponse());
          },
        );
        expect(connected).toEqual({
          status: "connected",
          port: 2222,
          descriptor,
        });
        expect(requests).toHaveLength(1);
        expect(requests[0]?.authorization).toBe("Bearer " + tokenB);
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenB, port: 2222 }),
        );
        expect(storedCredentials()).toEqual({
          token: Redacted.make(tokenB),
          port: 2222,
        });
      },
    );
  });
});

describe("web connector health probe", () => {
  const healthOk = (): Response => jsonResponse({ status: "ok" });
  const isHealth = (request: RecordedRequest): boolean =>
    request.url.endsWith("/health");

  it("probes /health without authorization and preserves connection and credentials", () =>
    withHarness(
      {
        stored: { token: tokenA, port: 48456 },
        handler: (request) =>
          isHealth(request) ? healthOk() : descriptorResponse(),
      },
      async ({ atoms, registry, storage, requests, storedCredentials }) => {
        const connected = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.mount(atoms.initializeAtom);
          },
        );
        expect(connected.status).toBe("connected");
        expect(registry.get(atoms.healthStateAtom)).toEqual({
          status: "idle",
        });

        const healthStates: ConnectorHealthState[] = [];
        registry.subscribe(
          atoms.healthStateAtom,
          (state) => healthStates.push(state),
          { immediate: true },
        );
        registry.mount(atoms.probeHealthAtom);

        const detected = await waitForAtomValue(
          registry,
          atoms.healthStateAtom,
          (state) => state.status === "detected",
          () => {
            registry.set(atoms.probeHealthAtom, 48456);
          },
          "detected health",
        );

        expect(detected).toEqual({ status: "detected", port: 48456 });
        expect(healthStates).toContainEqual({
          status: "checking",
          port: 48456,
        });
        const healthRequests = requests.filter(isHealth);
        expect(healthRequests).toHaveLength(1);
        expect(healthRequests[0]?.method).toBe("GET");
        expect(healthRequests[0]?.url).toContain(
          "http://127.0.0.1:48456/health",
        );
        expect(healthRequests[0]?.authorization).toBeNull();
        expect(healthRequests[0]?.storedDuringRequest).toBe(
          JSON.stringify({ token: tokenA, port: 48456 }),
        );
        expect(registry.get(atoms.stateAtom)).toEqual(connected);
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenA, port: 48456 }),
        );
        expect(storedCredentials()).toEqual({
          token: Redacted.make(tokenA),
          port: 48456,
        });
      },
    ));

  it("keeps the latest probed port", () =>
    withHarness(
      {
        handler: (request) =>
          isHealth(request) ? healthOk() : descriptorResponse(),
      },
      async ({ atoms, registry }) => {
        registry.mount(atoms.probeHealthAtom);

        await waitForAtomValue(
          registry,
          atoms.healthStateAtom,
          (state) => state.status === "detected" && state.port === 1111,
          () => {
            registry.set(atoms.probeHealthAtom, 1111);
          },
          "detected 1111",
        );
        const latest = await waitForAtomValue(
          registry,
          atoms.healthStateAtom,
          (state) => state.status === "detected" && state.port === 2222,
          () => {
            registry.set(atoms.probeHealthAtom, 2222);
          },
          "detected 2222",
        );

        expect(latest).toEqual({ status: "detected", port: 2222 });
        expect(registry.get(atoms.healthStateAtom)).toEqual({
          status: "detected",
          port: 2222,
        });
      },
    ));

  it("reports unreachable when the health request fails", () =>
    withHarness(
      {
        handler: (request) => {
          if (isHealth(request)) {
            throw new TypeError("fetch failed");
          }
          return descriptorResponse();
        },
      },
      async ({ atoms, registry }) => {
        registry.mount(atoms.probeHealthAtom);
        const state = await waitForAtomValue(
          registry,
          atoms.healthStateAtom,
          (next) => next.status === "unreachable",
          () => {
            registry.set(atoms.probeHealthAtom, 48456);
          },
          "unreachable health",
        );
        expect(state).toEqual({
          status: "unreachable",
          port: 48456,
          reason: "unreachable",
        });
      },
    ));

  it("reports timeout when the health request stalls", () =>
    withHarness(
      {
        timeout: Duration.millis(25),
        handler: (request) => {
          if (isHealth(request)) {
            return new Promise<Response>(() => {});
          }
          return descriptorResponse();
        },
      },
      async ({ atoms, registry }) => {
        registry.mount(atoms.probeHealthAtom);
        const state = await waitForAtomValue(
          registry,
          atoms.healthStateAtom,
          (next) => next.status === "unreachable",
          () => {
            registry.set(atoms.probeHealthAtom, 48456);
          },
          "timed out health",
        );
        expect(state).toEqual({
          status: "unreachable",
          port: 48456,
          reason: "timeout",
        });
      },
    ));

  it("reports protocol errors for invalid health responses", () =>
    withHarness(
      {
        handler: (request) =>
          isHealth(request)
            ? jsonResponse({ status: "degraded" })
            : descriptorResponse(),
      },
      async ({ atoms, registry }) => {
        registry.mount(atoms.probeHealthAtom);
        const state = await waitForAtomValue(
          registry,
          atoms.healthStateAtom,
          (next) => next.status === "protocol-error",
          () => {
            registry.set(atoms.probeHealthAtom, 48456);
          },
          "protocol error health",
        );
        expect(state).toEqual({ status: "protocol-error", port: 48456 });
      },
    ));

  it("rejects invalid health ports without making a request", () =>
    withHarness({}, async ({ atoms, registry, storage, requests }) => {
      registry.mount(atoms.probeHealthAtom);
      const state = await waitForAtomValue(
        registry,
        atoms.healthStateAtom,
        (next) => next.status === "invalid-port",
        () => {
          registry.set(atoms.probeHealthAtom, 0);
        },
        "invalid health port",
      );
      expect(state).toEqual({ status: "invalid-port", port: 0 });
      expect(requests).toHaveLength(0);
      expect(storage.data.size).toBe(0);
    }));
});

describe("web connector retry behavior", () => {
  it("keeps connection-lost across repeated failures and reconnects on success", () => {
    let attempts = 0;
    const handler: FetchHandler = () => {
      attempts += 1;
      if (attempts === 1 || attempts === 4) {
        return descriptorResponse();
      }
      throw new TypeError("fetch failed");
    };
    return withHarness(
      {
        stored: { token: tokenA, port: 48456 },
        handler,
      },
      async ({ atoms, registry, storage, requests, storedCredentials }) => {
        registry.mount(atoms.revalidateAtom);

        const connected = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.set(atoms.revalidateAtom, null);
          },
        );
        expect(connected.status).toBe("connected");

        const lost = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connection-lost",
          () => {
            registry.set(atoms.revalidateAtom, null);
          },
        );
        expect(lost).toEqual({
          status: "connection-lost",
          port: 48456,
          descriptor,
        });

        const stillLost = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connection-lost",
          () => {
            registry.set(atoms.revalidateAtom, null);
          },
        );
        expect(stillLost).toEqual(lost);
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenA, port: 48456 }),
        );
        expect(storedCredentials()).toEqual({
          token: Redacted.make(tokenA),
          port: 48456,
        });

        const resumed = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.set(atoms.revalidateAtom, null);
          },
        );
        expect(resumed).toEqual({
          status: "connected",
          port: 48456,
          descriptor,
        });
        expect(requests).toHaveLength(4);
      },
    );
  });

  it("stays unreachable across repeated failures before any connection", () =>
    withHarness(
      {
        stored: { token: tokenA, port: 48456 },
        handler: () => {
          throw new TypeError("fetch failed");
        },
      },
      async ({ atoms, registry, storage, requests, storedCredentials }) => {
        registry.mount(atoms.revalidateAtom);

        const first = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "unreachable",
          () => {
            registry.set(atoms.revalidateAtom, null);
          },
        );
        expect(first).toEqual({
          status: "unreachable",
          port: 48456,
          reason: "unreachable",
        });

        const second = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "unreachable",
          () => {
            registry.set(atoms.revalidateAtom, null);
          },
        );
        expect(second).toEqual(first);
        expect(requests).toHaveLength(2);
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenA, port: 48456 }),
        );
        expect(storedCredentials()).toEqual({
          token: Redacted.make(tokenA),
          port: 48456,
        });
      },
    ));

  it("retries an unreachable fragment candidate without falling back to stored credentials", () => {
    let candidateAttempts = 0;
    const handler: FetchHandler = (request) => {
      if (request.authorization === "Bearer " + tokenB) {
        candidateAttempts += 1;
        if (candidateAttempts === 1) {
          throw new TypeError("fetch failed");
        }
      }
      return descriptorResponse();
    };
    return withHarness(
      {
        hash: "#token=" + tokenB + "&port=2222",
        stored: { token: tokenA, port: 1111 },
        handler,
      },
      async ({ atoms, registry, storage, requests, storedCredentials }) => {
        registry.mount(atoms.revalidateAtom);
        const states = observeStates(registry, atoms.stateAtom);

        const unreachable = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "unreachable",
          () => {
            registry.mount(atoms.initializeAtom);
          },
        );
        expect(unreachable).toEqual({
          status: "unreachable",
          port: 2222,
          reason: "unreachable",
        });
        expect(requests).toHaveLength(1);
        expect(requests[0]?.authorization).toBe("Bearer " + tokenB);
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenA, port: 1111 }),
        );

        const connected = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.set(atoms.revalidateAtom, null);
          },
        );
        expect(connected).toEqual({
          status: "connected",
          port: 2222,
          descriptor,
        });
        expect(requests).toHaveLength(2);
        expect(
          requests.every(
            (request) => request.authorization === "Bearer " + tokenB,
          ),
        ).toBe(true);
        expect(requests[1]?.url).toContain("http://127.0.0.1:2222/connector");
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenB, port: 2222 }),
        );
        expect(storedCredentials()).toEqual({
          token: Redacted.make(tokenB),
          port: 2222,
        });
        const unreachableIndex = states.findIndex(
          (entry) => entry.status === "unreachable",
        );
        expect(
          states
            .slice(unreachableIndex + 1)
            .some((entry) => entry.status === "disconnected"),
        ).toBe(false);
      },
    );
  });
});

describe("web connector scheduling", () => {
  const healthOk = (): Response => jsonResponse({ status: "ok" });
  const isHealth = (request: RecordedRequest): boolean =>
    request.url.endsWith("/health");

  it("waits for each health probe and aborts in-flight probes on port change or unmount", async () => {
    interface PendingProbe {
      readonly url: string;
      readonly signal: AbortSignal | null;
      readonly resolve: (response: Response) => void;
    }
    const pending: PendingProbe[] = [];
    const harness = createHarness({
      healthInterval: Duration.millis(15),
      handler: (request) => {
        if (!isHealth(request)) {
          return descriptorResponse();
        }
        return new Promise<Response>((resolve) => {
          pending.push({ url: request.url, signal: request.signal, resolve });
        });
      },
    });
    try {
      harness.registry.set(harness.atoms.healthPortAtom, 48456);
      const unmount = harness.registry.mount(harness.atoms.controllerAtom);
      try {
        await waitForCondition(
          () => pending.length === 1,
          "first health probe",
        );
        expect(pending[0]?.url).toContain("http://127.0.0.1:48456/health");
        await delay(50);
        expect(pending).toHaveLength(1);

        harness.registry.set(harness.atoms.healthPortAtom, 48457);
        await waitForCondition(
          () => pending.length === 2,
          "health probe on new port",
        );
        expect(pending[1]?.url).toContain("http://127.0.0.1:48457/health");
        await waitForCondition(
          () => pending[0]?.signal?.aborted === true,
          "aborted probe on old port",
        );

        pending[1]?.resolve(healthOk());
        await waitForAtomValue(
          harness.registry,
          harness.atoms.healthStateAtom,
          (state) => state.status === "detected" && state.port === 48457,
          () => {},
          "detected health on new port",
        );
        await waitForCondition(
          () => pending.length === 3,
          "next health probe after resolution",
        );
        expect(pending[2]?.url).toContain("http://127.0.0.1:48457/health");

        // Resolving an aborted probe must not overwrite the current port.
        pending[0]?.resolve(healthOk());
        await delay(10);
        expect(harness.registry.get(harness.atoms.healthStateAtom)).not.toEqual(
          { status: "detected", port: 48456 },
        );

        unmount();
        await waitForCondition(
          () => pending[2]?.signal?.aborted === true,
          "aborted probe on unmount",
        );
      } finally {
        harness.cleanup();
      }
    } finally {
      for (const entry of pending) {
        entry.resolve(healthOk());
      }
    }
  });

  it("sleeps after each retry attempt and resets attempts on connect", async () => {
    let descriptorRequests = 0;
    const pending: Array<{
      readonly resolve: (response: Response) => void;
    }> = [];
    const harness = createHarness({
      stored: { token: tokenA, port: 48456 },
      retryInterval: Duration.millis(15),
      healthInterval: Duration.millis(10_000),
      handler: (request) => {
        if (isHealth(request)) {
          return healthOk();
        }
        descriptorRequests += 1;
        if (descriptorRequests === 1) {
          throw new TypeError("fetch failed");
        }
        return new Promise<Response>((resolve) => {
          pending.push({ resolve });
        });
      },
    });
    try {
      const unmount = harness.registry.mount(harness.atoms.controllerAtom);
      try {
        await waitForCondition(
          () => pending.length === 1,
          "retry attempt request",
        );
        expect(descriptorRequests).toBe(2);
        expect(harness.registry.get(harness.atoms.retryAttemptsAtom)).toBe(1);

        await delay(50);
        expect(descriptorRequests).toBe(2);
        expect(harness.registry.get(harness.atoms.retryAttemptsAtom)).toBe(1);

        pending[0]?.resolve(descriptorResponse());
        await waitForCondition(
          () =>
            harness.registry.get(harness.atoms.stateAtom).status ===
            "connected",
          "connected after retry",
        );
        await waitForCondition(
          () => harness.registry.get(harness.atoms.retryAttemptsAtom) === 0,
          "retry attempts reset",
        );
        expect(descriptorRequests).toBe(2);
      } finally {
        unmount();
        harness.cleanup();
      }
    } finally {
      for (const entry of pending) {
        entry.resolve(descriptorResponse());
      }
    }
  });

  it("shares retry attempts across controller remounts and stops timers when unmounted", async () => {
    let descriptorRequests = 0;
    const harness = createHarness({
      stored: { token: tokenA, port: 48456 },
      retryInterval: Duration.millis(20),
      healthInterval: Duration.millis(10_000),
      handler: (request) => {
        if (isHealth(request)) {
          return healthOk();
        }
        descriptorRequests += 1;
        throw new TypeError("fetch failed");
      },
    });
    try {
      const firstMount = harness.registry.mount(harness.atoms.controllerAtom);
      const secondMount = harness.registry.mount(harness.atoms.controllerAtom);
      try {
        await waitForCondition(
          () =>
            harness.registry.get(harness.atoms.retryAttemptsAtom) === 1 &&
            descriptorRequests === 2,
          "first auto retry",
        );

        firstMount();
        await waitForCondition(
          () =>
            harness.registry.get(harness.atoms.retryAttemptsAtom) === 2 &&
            descriptorRequests === 3,
          "second auto retry",
        );

        secondMount();
        await delay(100);
        expect(harness.registry.get(harness.atoms.retryAttemptsAtom)).toBe(2);
        expect(descriptorRequests).toBe(3);

        const remounted = harness.registry.mount(harness.atoms.controllerAtom);
        try {
          await waitForCondition(
            () =>
              harness.registry.get(harness.atoms.retryAttemptsAtom) === 3 &&
              descriptorRequests === 4,
            "retry after controller remount",
          );
        } finally {
          remounted();
        }
      } finally {
        firstMount();
        secondMount();
      }
    } finally {
      harness.cleanup();
    }
  });
});

describe("web connector connection monitoring", () => {
  it("moves a connected session to connection-lost when a background check fails", () => {
    let attempts = 0;
    const handler: FetchHandler = () => {
      attempts += 1;
      if (attempts === 1) {
        return descriptorResponse();
      }
      throw new TypeError("fetch failed");
    };
    return withHarness(
      {
        stored: { token: tokenA, port: 48456 },
        handler,
      },
      async ({ atoms, registry, storage, requests, storedCredentials }) => {
        registry.mount(atoms.revalidateAtom);
        registry.mount(atoms.monitorAtom);

        const connected = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.set(atoms.revalidateAtom, null);
          },
        );
        expect(connected).toEqual({
          status: "connected",
          port: 48456,
          descriptor,
        });

        const observed = observeStates(registry, atoms.stateAtom);
        const lost = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connection-lost",
          () => {
            registry.set(atoms.monitorAtom, {
              descriptor,
              port: 48456,
            });
          },
        );
        expect(lost).toEqual({
          status: "connection-lost",
          port: 48456,
          descriptor,
        });
        expect(observed.map((state) => state.status)).toEqual([
          "connected",
          "connection-lost",
        ]);
        expect(requests).toHaveLength(2);
        expect(storage.data.get(ConnectorStorageKey)).toBe(
          JSON.stringify({ token: tokenA, port: 48456 }),
        );
        expect(storedCredentials()).toEqual({
          token: Redacted.make(tokenA),
          port: 48456,
        });
      },
    );
  });

  it("refreshes a connected session without a connecting transition when a background check succeeds", () =>
    withHarness(
      {
        stored: { token: tokenA, port: 48456 },
        handler: () => descriptorResponse(),
      },
      async ({ atoms, registry, requests }) => {
        registry.mount(atoms.revalidateAtom);
        registry.mount(atoms.monitorAtom);

        await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.set(atoms.revalidateAtom, null);
          },
        );

        const observed = observeStates(registry, atoms.stateAtom);
        const refreshed = await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.set(atoms.monitorAtom, {
              descriptor,
              port: 48456,
            });
          },
        );
        expect(refreshed).toEqual({
          status: "connected",
          port: 48456,
          descriptor,
        });
        expect(observed.map((state) => state.status)).toEqual([
          "connected",
          "connected",
        ]);
        expect(requests).toHaveLength(2);
      },
    ));
});

describe("web connector password reveal atom", () => {
  it("reveals a deployment password and clears the retained result on reset", () =>
    withHarness(
      {
        stored: { token: tokenA, port: 48456 },
        handler: (request) => {
          if (request.method === "POST") {
            return new Response(
              JSON.stringify({ password: "generated-secret" }),
              {
                status: 200,
                headers: {
                  "content-type": "application/json",
                  "cache-control": "no-store",
                },
              },
            );
          }
          return descriptorResponse();
        },
      },
      async ({ atoms, registry, requests }) => {
        await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.mount(atoms.initializeAtom);
          },
        );
        const atom = atoms.revealDeploymentPasswordAtom;
        const result = await waitForAtomValue(
          registry,
          atom,
          AsyncResult.isSuccess,
          () => {
            registry.set(atom, { id: "dep-1" });
          },
          "reveal password atom",
        );
        if (!AsyncResult.isSuccess(result)) {
          throw new Error("Expected a successful reveal result");
        }
        expect(result.value).toEqual({ password: "generated-secret" });
        const revealRequest = requests.find(
          (request) => request.method === "POST",
        );
        expect(revealRequest?.url).toContain(
          "/deployments/dep-1/password/reveal",
        );
        expect(revealRequest?.authorization).toBe("Bearer " + tokenA);

        expect(JSON.stringify(registry.get(atom))).toContain(
          "generated-secret",
        );
        registry.set(atom, Atom.Reset);
        expect(JSON.stringify(registry.get(atom))).not.toContain(
          "generated-secret",
        );
        expect(AsyncResult.isSuccess(registry.get(atom))).toBe(false);
      },
    ));

  it("holds no secret in the atom result while reveal is pending", () => {
    const response = deferredResponse();
    return withHarness(
      {
        stored: { token: tokenA, port: 48456 },
        handler: (request) => {
          if (request.method === "POST") {
            return response.promise;
          }
          return descriptorResponse();
        },
      },
      async ({ atoms, registry }) => {
        await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.mount(atoms.initializeAtom);
          },
        );
        const atom = atoms.revealDeploymentPasswordAtom;
        registry.set(atom, { id: "dep-1" });
        const pendingResult = registry.get(atom);
        expect(pendingResult.waiting).toBe(true);
        expect(JSON.stringify(pendingResult)).not.toContain("pending-secret");
        response.resolve(
          new Response(JSON.stringify({ password: "pending-secret" }), {
            status: 200,
            headers: {
              "content-type": "application/json",
              "cache-control": "no-store",
            },
          }),
        );
        const result = await waitForAtomValue(
          registry,
          atom,
          AsyncResult.isSuccess,
          () => {},
          "pending reveal completion",
        );
        expect(JSON.stringify(result)).toContain("pending-secret");
        registry.set(atom, Atom.Reset);
        expect(JSON.stringify(registry.get(atom))).not.toContain(
          "pending-secret",
        );
      },
    );
  });
});
