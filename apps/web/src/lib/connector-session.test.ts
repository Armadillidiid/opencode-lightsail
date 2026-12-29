import { describe, expect, it } from "vitest";
import { Redacted } from "effect";
import { ConnectorStorageKey } from "@opencode-bazook/client-runtime/connector/storage";
import {
  createAtomHarness,
  deferredResponse,
  descriptor,
  descriptorResponse,
  flushAsync,
  observeStates,
  tokenA,
  tokenB,
  unauthorizedResponse,
  waitForState,
  withAtomHarness,
} from "./connector-test-harness.ts";
import type {
  ConnectorFactoryOptions,
  FetchHandler,
  HarnessOptions,
} from "./connector-test-harness.ts";
import { createConnectorSession } from "./connector-session.ts";

const createSessionAtoms = (options: ConnectorFactoryOptions) =>
  createConnectorSession({
    sessionStorage: options.sessionStorage,
    fetch: options.fetch,
    timeout: options.timeout,
  });
const createHarness = (options: HarnessOptions = {}) =>
  createAtomHarness(options, createSessionAtoms);
type SessionHarness = ReturnType<typeof createHarness>;
const withHarness = (
  options: HarnessOptions,
  run: (harness: SessionHarness) => Promise<void>,
) => withAtomHarness(options, createSessionAtoms, run);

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
