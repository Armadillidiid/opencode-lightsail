import { describe, expect, it } from "vitest";
import { Duration, Redacted } from "effect";
import { ConnectorStorageKey } from "@opencode-bazook/client-runtime";
import { type ConnectorHealthState } from "./connector-state.ts";
import {
  createAtomHarness,
  descriptorResponse,
  jsonResponse,
  tokenA,
  waitForAtomValue,
  waitForState,
  withAtomHarness,
} from "./connector-test-harness.ts";
import type {
  ConnectorFactoryOptions,
  HarnessOptions,
  RecordedRequest,
} from "./connector-test-harness.ts";
import { createConnectorHealth } from "./connector-health.ts";
import { createConnectorSession } from "./connector-session.ts";

const createHealthAtoms = (options: ConnectorFactoryOptions) => {
  const session = createConnectorSession({
    sessionStorage: options.sessionStorage,
    fetch: options.fetch,
    timeout: options.timeout,
  });
  const health = createConnectorHealth(session.runtime, {
    fetch: options.fetch,
    timeout: options.timeout,
  });
  return { ...session, ...health };
};
const createHarness = (options: HarnessOptions = {}) =>
  createAtomHarness(options, createHealthAtoms);
type HealthHarness = ReturnType<typeof createHarness>;
const withHarness = (
  options: HarnessOptions,
  run: (harness: HealthHarness) => Promise<void>,
) => withAtomHarness(options, createHealthAtoms, run);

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
