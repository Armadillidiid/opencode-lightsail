import { describe, expect, it } from "vitest";
import { Duration } from "effect";
import {
  createAtomHarness,
  delay,
  descriptorResponse,
  jsonResponse,
  tokenA,
  waitForAtomValue,
  waitForCondition,
} from "./connector-test-harness.ts";
import type {
  ConnectorFactoryOptions,
  HarnessOptions,
  RecordedRequest,
} from "./connector-test-harness.ts";
import { createConnectorHealth } from "./connector-health.ts";
import { createConnectorSchedules } from "./connector-schedules.ts";
import { createConnectorSession } from "./connector-session.ts";

const createScheduleAtoms = (options: ConnectorFactoryOptions) => {
  const session = createConnectorSession({
    sessionStorage: options.sessionStorage,
    fetch: options.fetch,
    timeout: options.timeout,
  });
  const health = createConnectorHealth(session.runtime, {
    fetch: options.fetch,
    timeout: options.timeout,
  });
  const schedules = createConnectorSchedules(session, health, {
    retryInterval: options.retryInterval,
    healthInterval: options.healthInterval,
    monitorInterval: options.monitorInterval,
  });
  return { ...session, ...health, ...schedules };
};
const createHarness = (options: HarnessOptions = {}) =>
  createAtomHarness(options, createScheduleAtoms);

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
