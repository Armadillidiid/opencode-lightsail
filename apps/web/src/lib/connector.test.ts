import { describe, expect, it } from "vitest";
import { Redacted } from "effect";
import { ConnectorStorageKey } from "@opencode-bazook/client-runtime/connector/storage";
import {
  createAtomHarness,
  descriptor,
  descriptorResponse,
  observeStates,
  tokenA,
  tokenB,
  unauthorizedResponse,
  waitForState,
  withAtomHarness,
} from "./connector-test-harness.ts";
import type { FetchHandler, HarnessOptions } from "./connector-test-harness.ts";
import { createConnectorAtoms } from "./connector.ts";

const createHarness = (options: HarnessOptions = {}) =>
  createAtomHarness(options, createConnectorAtoms);
type ConnectorHarness = ReturnType<typeof createHarness>;
const withHarness = (
  options: HarnessOptions,
  run: (harness: ConnectorHarness) => Promise<void>,
) => withAtomHarness(options, createConnectorAtoms, run);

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
