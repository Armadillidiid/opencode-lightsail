import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectorState } from "#/lib/connector-state.ts";
import { createConnectorPolling, type ConnectorTimers } from "./polling.ts";
import {
  ConnectorHealthIntervalMs,
  ConnectorRetryIntervalMs,
} from "#/lib/connector-policy.ts";

const port = 48456;
const descriptor = { name: "opencode-bazook", version: "0.1.0" };

const unreachable = (targetPort = port): ConnectorState => ({
  status: "unreachable",
  port: targetPort,
  reason: "unreachable",
});

const disconnected = (): ConnectorState => ({ status: "disconnected" });

const connected: ConnectorState = {
  status: "connected",
  port,
  descriptor,
};

const stopStates: ReadonlyArray<readonly [string, ConnectorState]> = [
  ["connected", connected],
  ["invalid-token", { status: "invalid-token", port }],
  ["forbidden", { status: "forbidden", port }],
];

const healthStopStates: ReadonlyArray<readonly [string, ConnectorState]> = [
  ["connected", connected],
];

const healthContinueStates: ReadonlyArray<readonly [string, ConnectorState]> = [
  ["invalid-token", { status: "invalid-token", port }],
  ["forbidden", { status: "forbidden", port }],
];

const makePolling = (timers?: ConnectorTimers) => {
  vi.useFakeTimers();
  const revalidate = vi.fn();
  const probeHealth = vi.fn();
  const polling = createConnectorPolling({
    ...(timers === undefined ? {} : { timers }),
    revalidate,
    probeHealth,
  });
  return { polling, revalidate, probeHealth };
};

describe("connector polling", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("retries retryable states on the interval and increments attempts", () => {
    const { polling, revalidate } = makePolling();
    const listener = vi.fn();
    const unsubscribe = polling.subscribe(listener);

    polling.syncRetry(unreachable());
    expect(polling.attempts()).toBe(0);
    expect(revalidate).not.toHaveBeenCalled();

    vi.advanceTimersByTime(ConnectorRetryIntervalMs - 1);
    expect(revalidate).not.toHaveBeenCalled();
    expect(polling.attempts()).toBe(0);

    vi.advanceTimersByTime(1);
    expect(revalidate).toHaveBeenCalledTimes(1);
    expect(revalidate).toHaveBeenLastCalledWith(null);
    expect(polling.attempts()).toBe(1);

    vi.advanceTimersByTime(ConnectorRetryIntervalMs);
    expect(revalidate).toHaveBeenCalledTimes(2);
    expect(polling.attempts()).toBe(2);
    expect(listener).toHaveBeenCalled();

    unsubscribe();
  });

  it("passes the last known-good snapshot when retrying a lost connection", () => {
    const { polling, revalidate } = makePolling();
    polling.syncRetry({
      status: "connection-lost",
      port,
      descriptor,
    });

    vi.advanceTimersByTime(ConnectorRetryIntervalMs);

    expect(revalidate).toHaveBeenCalledWith({ descriptor, port });
  });

  it("preserves attempts across connecting and resets them on a port change", () => {
    const { polling, revalidate } = makePolling();
    polling.syncRetry(unreachable());
    vi.advanceTimersByTime(ConnectorRetryIntervalMs);
    expect(polling.attempts()).toBe(1);

    polling.syncRetry({ status: "connecting", port });
    vi.advanceTimersByTime(ConnectorRetryIntervalMs * 2);
    expect(revalidate).toHaveBeenCalledTimes(1);
    expect(polling.attempts()).toBe(1);

    polling.syncRetry(unreachable());
    vi.advanceTimersByTime(ConnectorRetryIntervalMs);
    expect(revalidate).toHaveBeenCalledTimes(2);
    expect(polling.attempts()).toBe(2);

    polling.syncRetry(unreachable(port + 1));
    expect(polling.attempts()).toBe(0);
    vi.advanceTimersByTime(ConnectorRetryIntervalMs);
    expect(revalidate).toHaveBeenCalledTimes(3);
    expect(polling.attempts()).toBe(1);
  });

  it.each(stopStates)(
    "stops retrying and resets attempts on %s",
    (_label, stopState) => {
      const { polling, revalidate } = makePolling();
      polling.syncRetry(unreachable());
      vi.advanceTimersByTime(ConnectorRetryIntervalMs);
      expect(polling.attempts()).toBe(1);
      expect(revalidate).toHaveBeenCalledTimes(1);

      polling.syncRetry(stopState);
      expect(polling.attempts()).toBe(0);

      vi.advanceTimersByTime(ConnectorRetryIntervalMs * 5);
      expect(revalidate).toHaveBeenCalledTimes(1);
    },
  );

  it("probes health immediately and on each interval while disconnected", () => {
    const { polling, probeHealth } = makePolling();
    polling.syncHealth(disconnected(), port);
    expect(probeHealth).toHaveBeenCalledTimes(1);
    expect(probeHealth).toHaveBeenLastCalledWith(port);

    vi.advanceTimersByTime(ConnectorHealthIntervalMs - 1);
    expect(probeHealth).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    expect(probeHealth).toHaveBeenCalledTimes(2);
    expect(probeHealth).toHaveBeenLastCalledWith(port);

    vi.advanceTimersByTime(ConnectorHealthIntervalMs);
    expect(probeHealth).toHaveBeenCalledTimes(3);
  });

  it("does not probe health without a valid port", () => {
    const { polling, probeHealth } = makePolling();
    polling.syncHealth(disconnected(), undefined);
    polling.syncHealth(disconnected(), 0);

    vi.advanceTimersByTime(ConnectorHealthIntervalMs * 2);

    expect(probeHealth).not.toHaveBeenCalled();
  });

  it.each(healthStopStates)(
    "stops health polling when state becomes %s",
    (_label, stopState) => {
      const { polling, probeHealth } = makePolling();
      polling.syncHealth(disconnected(), port);
      vi.advanceTimersByTime(ConnectorHealthIntervalMs);
      expect(probeHealth).toHaveBeenCalledTimes(2);

      polling.syncHealth(stopState, port);
      vi.advanceTimersByTime(ConnectorHealthIntervalMs * 5);
      expect(probeHealth).toHaveBeenCalledTimes(2);
    },
  );

  it.each(healthContinueStates)(
    "keeps health polling while state is %s",
    (_label, continueState) => {
      const { polling, probeHealth } = makePolling();
      polling.syncHealth(disconnected(), port);
      vi.advanceTimersByTime(ConnectorHealthIntervalMs);
      expect(probeHealth).toHaveBeenCalledTimes(2);

      polling.syncHealth(continueState, port);
      vi.advanceTimersByTime(ConnectorHealthIntervalMs);
      expect(probeHealth).toHaveBeenCalledTimes(4);
    },
  );

  it("schedules through injected timers and cancels them on dispose", () => {
    const scheduled: Array<{ callback: () => void; intervalMs: number }> = [];
    const cancel = vi.fn();
    const timers: ConnectorTimers = {
      setInterval: (callback, intervalMs) => {
        scheduled.push({ callback, intervalMs });
        return cancel;
      },
    };
    const revalidate = vi.fn();
    const probeHealth = vi.fn();
    const polling = createConnectorPolling({
      timers,
      revalidate,
      probeHealth,
    });

    polling.syncRetry(unreachable());
    polling.syncHealth(disconnected(), port);
    expect(scheduled).toHaveLength(2);
    expect(scheduled[0]?.intervalMs).toBe(ConnectorRetryIntervalMs);
    expect(scheduled[1]?.intervalMs).toBe(ConnectorHealthIntervalMs);
    expect(probeHealth).toHaveBeenCalledTimes(1);

    scheduled[0]?.callback();
    scheduled[1]?.callback();
    expect(revalidate).toHaveBeenCalledTimes(1);
    expect(probeHealth).toHaveBeenCalledTimes(2);
    expect(polling.attempts()).toBe(1);

    polling.dispose();
    expect(cancel).toHaveBeenCalledTimes(2);
  });
});
